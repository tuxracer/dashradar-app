import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Check,
  ChevronLeft,
  CloudOff,
  GalleryHorizontal,
  ImageOff,
  PenLine,
  ScanSearch,
  Trash2,
} from "lucide-react";
import { AnnotationBoxes } from "@/components/AnnotationBoxes";
import { BoxCloseUp, CloseUpButton } from "@/components/BoxCloseUp";
import { useGridKeys } from "@/utils/useGridKeys";
import { BoxEditor } from "@/components/BoxEditor";
import { ROW_ENTER_STAGGER_MS } from "@/components/DeveloperScreen";
import {
  ProjectReview,
  REVIEW_MEASURE_CONCURRENCY,
  smallestSeen,
} from "@/components/ProjectReview";
import {
  DELETE_CONFIRM_MESSAGE,
  DELETE_FAILED_TEXT,
  DELETED_TEXT,
  DRAW_DONE_TEXT,
  DRAW_FAILED_TEXT,
  DRAW_HINT,
  LOG_TOAST_MS,
  WORDY_TOOLS_MAX,
  RATE_BUTTON_TONE,
  RATE_DONE_TEXT,
  RATE_FAILED_TEXT,
  ratingsOfferedFor,
} from "@/components/UploadLogScreen";
import { RATING_ICON, RATING_TEXT } from "@/components/UploadToast";
import { useSampleUpload } from "@/context/SampleUploadContext";
import { useSettings } from "@/context/SettingsContext";
import { readKept, writeKept } from "@/lib/reviewKept";
import { readMeasures, writeMeasures } from "@/lib/reviewMeasures";
import { PROJECT_PAGE_SIZE } from "@/lib/roboflowUpload";
import type {
  LoggedUpload,
  ProjectAnnotation,
  ProjectImage,
  ProjectImageDetails,
  ProjectLabelOutcome,
  RateOutcome,
  Rating,
  UploadFailure,
} from "@/lib/roboflowUpload";
import type { NormalizedBox } from "@/types";
import {
  ALREADY_LABELED_TEXT,
  LOG_TABS,
  NO_ADDRESS_TEXT,
  PROBE_BLOCKED_TEXT,
  PROBE_LOADED_TEXT,
  PROJECT_DELETE_CONFIRM_MESSAGE,
  PROJECT_FAILURE_TEXT,
  PROJECT_LOADING_DELAY_MS,
  PROJECT_ORDER_TEXT,
  PROJECT_SHOWN_STEP,
  PROJECT_STAGGER_TILES,
} from "./consts";
import type { LogTab, ProjectOrder } from "./consts";

export * from "./consts";

const clockFormat = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

const dayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
});

type LogTabsProps = {
  tab: LogTab;
  /** Whether the two share the row's whole width in portrait. */
  fill?: boolean;
  onTab: (tab: LogTab) => void;
};

/** The switch between this device's log and the whole project. */
export const LogTabs = ({ tab, fill = false, onTab }: LogTabsProps) => (
  <div
    className={`flex gap-2 ${fill ? "min-w-0 flex-1 landscape:flex-none" : ""}`}
  >
    {LOG_TABS.map(({ tab: each, label }) => (
      <button
        key={each}
        type="button"
        data-testid={`log-tab-${each}`}
        aria-pressed={each === tab}
        onClick={() => onTab(each)}
        className={`min-h-14 whitespace-nowrap rounded-xl px-4 text-base font-semibold tracking-[0.12em] transition-colors motion-reduce:transition-none ${
          fill ? "flex-1 landscape:flex-none" : ""
        } ${
          each === tab
            ? "bg-hud-amber text-surface"
            : "bg-white/10 text-white/70"
        }`}
      >
        {label}
      </button>
    ))}
  </div>
);

type ThumbnailProps = {
  image: ProjectImage;
};

/**
 * A project image's picture, straight from Roboflow. A plain request on
 * purpose: Roboflow's image host sends no CORS headers, so it loads only where
 * the page is isolated as `credentialless` (Chromium) and shows the mark
 * elsewhere.
 */
const Thumbnail = ({ image }: ThumbnailProps) => {
  const [failed, setFailed] = useState(false);
  return image.thumbnail && !failed ? (
    <img
      src={image.thumbnail}
      loading="lazy"
      alt=""
      draggable={false}
      onError={() => setFailed(true)}
      className="absolute inset-0 h-full w-full object-cover"
    />
  ) : (
    <span className="absolute inset-0 flex items-center justify-center text-white/30">
      <ImageOff className="h-8 w-8" strokeWidth={2} />
    </span>
  );
};

/** What trying one address for a picture came to, for the screen to say. */
const probe = async (url: string): Promise<string> => {
  try {
    const response = await fetch(url, { mode: "cors" });
    return response.ok ? PROBE_LOADED_TEXT : `HTTP ${response.status}`;
  } catch {
    // A refused CORS check and an unreachable host look the same from here.
    return PROBE_BLOCKED_TEXT;
  }
};

/** An address cut down to what tells two of them apart on a phone's width. */
const shortAddress = (url: string): string => {
  try {
    const { host, pathname } = new URL(url);
    return `${host}${pathname.length > 28 ? `…${pathname.slice(-28)}` : pathname}`;
  } catch {
    return url;
  }
};

type OpenedPictureProps = {
  image: ProjectImage;
  /** Whether the picture has the panel's full width, or sits small beside the text. */
  large: boolean;
  /** A tap on the picture, which swaps between the two. */
  onTap: () => void;
  readUrls?: (id: string) => Promise<ProjectImageDetails | undefined>;
};

/**
 * The opened image's picture. It tries the addresses Roboflow itself gives
 * for the image before the one built from the listing, and when none of them
 * loads it says what each came to, since a wrong address and a refused
 * cross-origin request leave the same blank square. Until one of them has
 * loaded, the sheet's thumbnail stands in underneath: the browser already
 * holds it, so the box is never empty while the full picture is on its way.
 * Keyed by image where it is used.
 */
const OpenedPicture = ({
  image,
  large,
  onTap,
  readUrls,
}: OpenedPictureProps) => {
  const [candidates, setCandidates] = useState<string[]>();
  const [annotation, setAnnotation] = useState<ProjectAnnotation>();
  const [failed, setFailed] = useState(0);
  // The address whose picture has arrived, which retires the stand-in.
  const [loaded, setLoaded] = useState<string>();
  const [standInFailed, setStandInFailed] = useState(false);
  const [report, setReport] = useState<string[]>();
  const { id, thumbnail } = image;

  useEffect(() => {
    let cancelled = false;
    void (readUrls?.(id) ?? Promise.resolve(undefined)).then((urls) => {
      if (!cancelled) {
        setAnnotation(urls?.annotation);
        setCandidates(
          [urls?.original, urls?.thumb, thumbnail].filter(
            (url, index, all): url is string =>
              url !== undefined && all.indexOf(url) === index,
          ),
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [id, thumbnail, readUrls]);

  const exhausted = candidates !== undefined && failed >= candidates.length;
  useEffect(() => {
    if (!exhausted) {
      return;
    }
    let cancelled = false;
    void Promise.all(
      candidates.map(
        async (url) => `${shortAddress(url)}: ${await probe(url)}`,
      ),
    ).then((lines) => {
      if (!cancelled) {
        setReport(lines.length > 0 ? lines : [NO_ADDRESS_TEXT]);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [exhausted, candidates]);

  const current = candidates?.[failed];
  const arrived = current !== undefined && loaded === current;
  const standIn =
    thumbnail !== undefined && !standInFailed && !exhausted && !arrived;
  return (
    <>
      <div
        data-testid="project-picture-box"
        onClick={onTap}
        className={`relative aspect-square shrink-0 animate-swap-in overflow-hidden rounded-xl bg-white/5 motion-reduce:animate-none landscape:max-h-none landscape:w-full ${
          large ? "max-h-[32vh] w-full" : "w-28"
        }`}
      >
        {standIn && (
          <img
            src={thumbnail}
            alt=""
            draggable={false}
            data-testid="project-picture-stand-in"
            onError={() => setStandInFailed(true)}
            className="absolute inset-0 h-full w-full object-contain"
          />
        )}
        {current && (
          <img
            key={current}
            src={current}
            alt=""
            draggable={false}
            data-testid="project-picture"
            onLoad={() => setLoaded(current)}
            onError={() => setFailed((count) => count + 1)}
            className="absolute inset-0 h-full w-full object-contain"
          />
        )}
        {!current && !standIn && (
          <span className="absolute inset-0 flex items-center justify-center text-white/30">
            <ImageOff className="h-8 w-8" strokeWidth={2} />
          </span>
        )}
        {current && <AnnotationBoxes annotation={annotation} />}
        {report && (
          <span
            data-testid="project-picture-report"
            className="absolute inset-x-0 bottom-0 flex flex-col gap-1 bg-surface/80 p-3 text-xs font-medium text-white/80"
          >
            {report.map((line) => (
              <span key={line} className="break-all">
                {line}
              </span>
            ))}
          </span>
        )}
      </div>
    </>
  );
};

type CloseUpProps = {
  image: ProjectImage;
  readUrls?: OpenedPictureProps["readUrls"];
  onTurn: (by: 1 | -1) => void;
  fromEnd: boolean;
  onRemove?: () => void;
  sending: boolean;
  onClose: () => void;
};

/**
 * The close-up over one project image, from what Roboflow says is boxed on it
 * and the full picture it serves. Keyed by image where it is used.
 */
const CloseUp = ({ image, readUrls, ...viewer }: CloseUpProps) => {
  const [details, setDetails] = useState<ProjectImageDetails>();
  const { id } = image;
  useEffect(() => {
    let cancelled = false;
    void readUrls?.(id).then((answer) => {
      if (!cancelled) {
        setDetails(answer);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [id, readUrls]);
  return (
    <BoxCloseUp
      src={details?.original ?? image.original}
      annotation={details?.annotation}
      {...viewer}
    />
  );
};

const toneOf = ({ rating }: ProjectImage): string => {
  if (rating === "correct" || rating === "drawn") {
    return "text-hud-amber";
  }
  return rating === "wrong" ? "text-white" : "text-white/60";
};

/** The pixel size of a picture at an address, which a label is written in. */
const sizeOf = (url: string) =>
  new Promise<{ width: number; height: number } | undefined>((resolve) => {
    const picture = new Image();
    picture.onload = () => {
      resolve({ width: picture.naturalWidth, height: picture.naturalHeight });
    };
    picture.onerror = () => {
      resolve(undefined);
    };
    picture.src = url;
  });

type Upload = NonNullable<ReturnType<typeof useSampleUpload>>;

type DrawingProps = {
  image: ProjectImage;
  /** This device's log entry for the image, if it uploaded it. */
  logged?: LoggedUpload;
  upload: Upload;
  saving: boolean;
  onSave: (boxes: readonly NormalizedBox[]) => void;
  onCancel: () => void;
};

/**
 * The drawing screen over one project image. It draws over the picture this
 * device kept when it has one, since that is the picture a fresh upload sends,
 * and over Roboflow's otherwise.
 */
const Drawing = ({ image, logged, upload, ...editor }: DrawingProps) => {
  const [src, setSrc] = useState<string>();
  const { id } = image;
  const seq = logged?.original === true ? logged.seq : undefined;
  const { readOriginal, readProjectImage } = upload;
  useEffect(() => {
    let cancelled = false;
    let minted: string | undefined;
    const reading =
      seq === undefined
        ? readProjectImage(id).then((urls) => urls?.original)
        : readOriginal(seq).then((blob) => {
            if (!blob || cancelled) {
              return undefined;
            }
            minted = URL.createObjectURL(blob);
            return minted;
          });
    void reading.then((url) => {
      if (!cancelled) {
        setSrc(url);
      }
    });
    return () => {
      cancelled = true;
      if (minted) {
        URL.revokeObjectURL(minted);
      }
    };
  }, [id, seq, readOriginal, readProjectImage]);
  return (
    <BoxEditor
      src={src}
      initial={logged?.drawn}
      reference={logged?.boxes}
      hint={DRAW_HINT}
      {...editor}
    />
  );
};

/** What has been read of the project so far. */
type Listing = {
  /** Every image read, in the order Roboflow gave them. */
  images: ProjectImage[];
  /** How many the project holds, when Roboflow says. */
  total?: number;
  /** Whether all of it has been read. */
  done: boolean;
  failure?: UploadFailure;
};

const EMPTY_LISTING: Listing = { images: [], done: false };

type ProjectImagesScreenProps = {
  onClose: () => void;
  /** Back to this device's own log. */
  onShowLog: () => void;
};

/**
 * Developer screen listing every image in the Roboflow project, whoever sent
 * it, read whole from Roboflow and sorted by date. Unlike the upload log it
 * holds nothing on the device, so it needs a connection and reads again each
 * time it is opened.
 */
export const ProjectImagesScreen = ({
  onClose,
  onShowLog,
}: ProjectImagesScreenProps) => {
  const upload = useSampleUpload();
  const readProject = upload?.readProject;
  const active = upload?.active ?? false;
  const [listing, setListing] = useState(EMPTY_LISTING);
  // Bumped to read the project again after a failure.
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<string>();
  const [order, setOrder] = useState<ProjectOrder>("newest");
  // A browser with no way to watch the sheet's end draws the whole sheet.
  const [shown, setShown] = useState(() =>
    typeof IntersectionObserver === "undefined"
      ? Number.POSITIVE_INFINITY
      : PROJECT_SHOWN_STEP,
  );

  // The whole project is read before any of it is shown: the sheet is sorted
  // by date, which Roboflow's listing is not, and a sort over part of it would
  // reshuffle under the reader as each page landed.
  useEffect(() => {
    if (!readProject || !active) {
      return;
    }
    let cancelled = false;
    const read = async () => {
      const images: ProjectImage[] = [];
      // By id, so a page that overlaps the last cannot list an image twice.
      const held = new Set<string>();
      let offset = 0;
      for (;;) {
        const page = await readProject(offset, PROJECT_PAGE_SIZE);
        if (cancelled) {
          return;
        }
        if ("failure" in page) {
          setListing((before) => ({ ...before, failure: page.failure }));
          return;
        }
        for (const image of page.images) {
          if (!held.has(image.id)) {
            held.add(image.id);
            images.push(image);
          }
        }
        offset += page.images.length;
        const done =
          page.images.length < PROJECT_PAGE_SIZE ||
          (page.total !== undefined && offset >= page.total);
        setListing({ images: [...images], total: page.total, done });
        if (done) {
          return;
        }
      }
    };
    void read();
    return () => {
      cancelled = true;
    };
  }, [readProject, active, attempt]);

  const waiting = active && !listing.done && listing.failure === undefined;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waiting) {
      return;
    }
    const timer = window.setTimeout(() => {
      setSlow(true);
    }, PROJECT_LOADING_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      setSlow(false);
    };
  }, [waiting]);

  // Whether the sheet leaves out images with nothing boxed on them.
  const [annotatedOnly, setAnnotatedOnly] = useState(false);
  const { failure, done } = listing;
  const images = useMemo(() => {
    if (!listing.done) {
      return [];
    }
    const towards = order === "newest" ? -1 : 1;
    // One with no date sorts as the oldest there is.
    return listing.images
      .filter(({ labels }) => !annotatedOnly || labels.length > 0)
      .toSorted((a, b) => towards * ((a.created ?? 0) - (b.created ?? 0)));
  }, [listing, order, annotatedOnly]);
  // What the reviewer steps through: only images with something boxed, since
  // it exists to judge whether what was boxed is worth training on.
  // Nor one already reviewed and kept, so a review picked up later starts
  // where the last one stopped.
  const { roboflowProject } = useSettings();
  const [kept, setKept] = useState(() => readKept(roboflowProject));
  const reviewable = useMemo(
    () => images.filter(({ id, labels }) => labels.length > 0 && !kept.has(id)),
    [images, kept],
  );
  // What Roboflow said of each image the review has asked about, null for one
  // it could not say anything of. It starts from what earlier visits stored
  // on this device, so a review asks only about images it has not measured.
  const [details, setDetails] = useState<
    ReadonlyMap<string, ProjectImageDetails | null>
  >(
    () =>
      new Map(
        [...readMeasures(roboflowProject)].map(([id, annotation]) => [
          id,
          { annotation },
        ]),
      ),
  );
  /** Holds new measures, and stores the ones still in the project. */
  const holdMeasures = (
    next: ReadonlyMap<string, ProjectImageDetails | null>,
  ) => {
    setDetails(next);
    // Only images the project still lists, or the store would grow for good,
    // and only ones Roboflow answered for, so a failure is asked about again.
    writeMeasures(
      roboflowProject,
      new Map(
        listing.images.flatMap(({ id }) => {
          const annotation = next.get(id)?.annotation;
          return annotation ? [[id, annotation] as const] : [];
        }),
      ),
    );
  };
  /** Forgets what was measured of an image whose label has just changed. */
  const forgetMeasure = (id: string) => {
    const next = new Map(details);
    if (next.delete(id)) {
      holdMeasures(next);
    }
  };
  // The review smallest box first: the detections with the least detail are
  // the ones most worth a look. One not measured keeps its place at the end.
  const reviewOrder = useMemo(() => {
    const area = ({ id }: ProjectImage) => {
      const annotation = details.get(id)?.annotation;
      const seen = annotation && smallestSeen(annotation);
      return seen ? seen.width * seen.height : Number.POSITIVE_INFINITY;
    };
    return reviewable.toSorted((a, b) => area(a) - area(b));
  }, [reviewable, details]);
  const readProjectImage = upload?.readProjectImage;
  const readMeasured = useCallback(
    async (id: string) => details.get(id) ?? (await readProjectImage?.(id)),
    [details, readProjectImage],
  );
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // How far the measuring before a review has got, while it runs.
  const [measuring, setMeasuring] = useState<{ done: number; of: number }>();
  /** Asks Roboflow about every image not yet measured, then opens the review. */
  const openReview = async () => {
    if (!readProjectImage || measuring) {
      return;
    }
    const waiting = reviewable.filter(({ id }) => !details.has(id));
    if (waiting.length > 0) {
      const found = new Map(details);
      let done = 0;
      setMeasuring({ done, of: waiting.length });
      const next = waiting[Symbol.iterator]();
      const work = async () => {
        for (const { id } of next) {
          const answer = await readProjectImage(id).catch(() => undefined);
          // Closed while this was out: nothing left to report to.
          if (!mounted.current) {
            return;
          }
          found.set(id, answer ?? null);
          done += 1;
          setMeasuring({ done, of: waiting.length });
        }
      };
      await Promise.all(
        Array.from({ length: REVIEW_MEASURE_CONCURRENCY }, work),
      );
      if (!mounted.current) {
        return;
      }
      holdMeasures(found);
      setMeasuring(undefined);
    }
    setReviewing(0);
  };
  const keep = (id: string, on: boolean) => {
    const after = new Set(kept);
    if (on) {
      after.add(id);
    } else {
      after.delete(id);
    }
    writeKept(roboflowProject, after);
    setKept(after);
  };
  const selected = images.find(({ id }) => id === picked) ?? images[0];

  // This device's log entry for the opened image, when it uploaded it. With
  // one, the image is rated the way the log rates it; without, only in place.
  const selectedId = selected?.id;
  const findLogged = upload?.findLogged;
  const [found, setFound] = useState<{ id: string; entry?: LoggedUpload }>();
  // Counts the changes made here, each of which can change that entry.
  const [edits, setEdits] = useState(0);
  useEffect(() => {
    if (selectedId === undefined || !findLogged) {
      return;
    }
    let cancelled = false;
    void findLogged(selectedId).then((entry) => {
      if (!cancelled) {
        setFound({ id: selectedId, entry });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedId, findLogged, edits]);
  const known = found !== undefined && found.id === selectedId;
  const logged = known ? found.entry : undefined;

  // Which image the reviewer is on, while it is open.
  const [reviewing, setReviewing] = useState<number>();
  // Whether the opened picture has been tapped up to the panel's full width.
  const [large, setLarge] = useState(false);
  const [drawing, setDrawing] = useState<string>();
  // The image the close-up is open over, if it is.
  const [closeUp, setCloseUp] = useState<{ of: string; fromEnd: boolean }>();
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState<{ text: string; failed: boolean }>();
  const sheetRef = useRef<HTMLDivElement>(null);
  const tiles = images.slice(0, shown);
  useGridKeys({
    grid: sheetRef,
    index: selected ? Math.max(tiles.indexOf(selected), 0) : 0,
    count: tiles.length,
    onSelect: (to) => setPicked(tiles[to].id),
    // The close-up and the review turn on the same keys.
    enabled:
      reviewing === undefined && drawing === undefined && closeUp === undefined,
  });
  useEffect(() => {
    if (!toast) {
      return;
    }
    const timer = window.setTimeout(() => {
      setToast(undefined);
    }, LOG_TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Nothing on it yet, as far as the listing can tell: no label and no rating
  // tag. Only such an image can be labeled in place.
  const bare =
    selected !== undefined &&
    selected.rating === "unrated" &&
    selected.labels.length === 0;
  const usable = active && selected !== undefined;
  // While the log is asked about a newly opened image, the buttons stay as
  // the last image left them, disabled: taking the row away for that moment
  // moved the whole sheet under it and back.
  const shownEntry = found?.entry;
  const held = sending || !known;
  const inPlace: Exclude<Rating, "drawn">[] = bare ? ["wrong"] : [];
  const offered = !usable
    ? []
    : shownEntry
      ? ratingsOfferedFor(shownEntry)
      : inPlace;
  const drawable =
    usable &&
    (shownEntry
      ? shownEntry.outcome === "uploaded" && shownEntry.original === true
      : bare);

  // Whether the row of tools is short enough to keep its words in portrait.
  // Close-up and keep come with anything boxed; delete is always there.
  const wordy =
    (selected?.labels.length ? 3 : 1) + (drawable ? 1 : 0) <= WORDY_TOOLS_MAX;
  /** Takes images this device deleted, or is uploading afresh, off the list. */
  const dropAll = (ids: readonly string[]) => {
    const gone = new Set(ids);
    setListing((before) => {
      const images = before.images.filter((image) => !gone.has(image.id));
      const fewer = before.images.length - images.length;
      return {
        ...before,
        images,
        total: before.total === undefined ? undefined : before.total - fewer,
      };
    });
  };
  const drop = (id: string) => {
    dropAll([id]);
  };
  const mark = (id: string, rating: Rating) => {
    setListing((before) => ({
      ...before,
      images: before.images.map((image) =>
        image.id === id ? { ...image, rating } : image,
      ),
    }));
  };
  /** Runs one request, holding the buttons until it ends. */
  const send = (sent: Promise<void>) => {
    setSending(true);
    void sent.then(() => {
      setSending(false);
      setEdits((count) => count + 1);
    });
  };
  /** Labels an image this device holds no copy of, where it sits. */
  const labelInPlace = async (
    image: ProjectImage,
    boxes: readonly NormalizedBox[],
  ): Promise<ProjectLabelOutcome> => {
    if (!upload) {
      return "rejected";
    }
    // The label is written in the full picture's pixels, so it has to load.
    const urls = await upload.readProjectImage(image.id);
    const size = urls?.original ? await sizeOf(urls.original) : undefined;
    return size ? upload.labelProjectImage(image, size, boxes) : "rejected";
  };
  /** Says how a label ended, and moves the list to match. */
  const settle = (
    image: ProjectImage,
    rating: Rating,
    outcome: RateOutcome | ProjectLabelOutcome,
    words: { rated: string; requeued: string; failed: string },
  ): boolean => {
    if (outcome === "rated") {
      forgetMeasure(image.id);
      mark(image.id, rating);
      setToast({ text: words.rated, failed: false });
      return true;
    }
    if (outcome === "requeued") {
      // It returns under a new id once the fresh upload lands.
      drop(image.id);
      setToast({ text: words.requeued, failed: false });
      return true;
    }
    setToast({
      text: outcome === "conflict" ? ALREADY_LABELED_TEXT : words.failed,
      failed: true,
    });
    return false;
  };
  const rate = (rating: Exclude<Rating, "drawn">) => {
    if (!upload || !selected) {
      return;
    }
    const image = selected;
    send(
      (logged
        ? upload.rateLogged(logged, rating)
        : labelInPlace(image, [])
      ).then((outcome) => {
        settle(image, rating, outcome, {
          ...RATE_DONE_TEXT,
          failed: RATE_FAILED_TEXT,
        });
      }),
    );
  };
  const annotate = (boxes: readonly NormalizedBox[]) => {
    if (!upload || !selected) {
      return;
    }
    const image = selected;
    // No boxes would mark the image as holding nothing, which is wrong's job.
    const sent =
      boxes.length === 0
        ? Promise.resolve<ProjectLabelOutcome>("rejected")
        : logged
          ? upload.annotateLogged(logged, boxes)
          : labelInPlace(image, boxes);
    send(
      sent.then((outcome) => {
        // Left open on a failure, so the boxes are there to send again.
        if (
          settle(image, "drawn", outcome, {
            ...DRAW_DONE_TEXT,
            failed: DRAW_FAILED_TEXT,
          })
        ) {
          setDrawing(undefined);
        }
      }),
    );
  };
  const remove = () => {
    if (
      !upload ||
      !selected ||
      !window.confirm(
        logged ? DELETE_CONFIRM_MESSAGE : PROJECT_DELETE_CONFIRM_MESSAGE,
      )
    ) {
      return;
    }
    const { id } = selected;
    // A close-up open over the image moves on to its neighbor, or closes.
    const onward = closeUp && (closeUpNear(1) ?? closeUpNear(-1));
    send(
      (logged
        ? upload.deleteLogged(logged)
        : upload.removeProjectImage(id)
      ).then((failed) => {
        if (!failed) {
          drop(id);
        }
        if (!failed && closeUp) {
          pick(onward?.id);
          setCloseUp(onward && { of: onward.id, fromEnd: false });
        }
        setToast({
          text: failed ? DELETE_FAILED_TEXT : DELETED_TEXT,
          failed: failed !== undefined,
        });
      }),
    );
  };
  /** Opens an image on the sheet, with enough of the sheet drawn to hold it. */
  const pick = (id: string | undefined) => {
    const place = images.findIndex((image) => image.id === id);
    setPicked(id);
    setShown((count) =>
      Math.max(
        count,
        Math.ceil((place + 1) / PROJECT_SHOWN_STEP) * PROJECT_SHOWN_STEP,
      ),
    );
  };
  /** The nearest image that way from the opened one with something boxed. */
  const closeUpNear = (by: 1 | -1) => {
    const from = images.findIndex(({ id }) => id === selected?.id);
    const within = by > 0 ? images.slice(from + 1) : images.slice(0, from);
    const boxed = ({ labels }: ProjectImage) => labels.length > 0;
    return by > 0 ? within.find(boxed) : within.findLast(boxed);
  };
  const turnCloseUp = (by: 1 | -1) => {
    const to = closeUpNear(by);
    if (to) {
      pick(to.id);
      setCloseUp({ of: to.id, fromEnd: by < 0 });
    }
  };
  const more = images.length > shown;
  /** Moves the reviewer on once the image it showed has left its list. */
  const leaveReviewed = () => {
    const left = reviewable.length - 1;
    // Closed once the last one is gone; otherwise held on the list.
    setReviewing((at) =>
      at === undefined || left === 0 ? undefined : Math.min(at, left - 1),
    );
  };
  const keepReviewed = (id: string) => {
    keep(id, true);
    leaveReviewed();
  };
  /** Deletes the image under review, which the next one takes the place of. */
  const removeReviewed = (id: string) => {
    if (!upload || !window.confirm(PROJECT_DELETE_CONFIRM_MESSAGE)) {
      return;
    }
    send(
      upload.removeProjectImages([id]).then(({ removed }) => {
        const gone = removed.includes(id);
        if (gone) {
          dropAll(removed);
          leaveReviewed();
        }
        setToast({
          text: gone ? DELETED_TEXT : DELETE_FAILED_TEXT,
          failed: !gone,
        });
      }),
    );
  };
  const count = images.length;
  // Tall bars first for newest first, so the icon alone says which way.
  const Ordered = order === "newest" ? ArrowDownWideNarrow : ArrowUpNarrowWide;
  const read = listing.images.length;
  // Draws more of the sheet as its end comes into view. Watched again after
  // each step, since an end still in view once the tiles land has to fire again.
  const sheetEnd = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const end = sheetEnd.current;
    if (!more || !end) {
      return;
    }
    const watcher = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setShown((drawn) => drawn + PROJECT_SHOWN_STEP);
      }
    });
    watcher.observe(end);
    return () => {
      watcher.disconnect();
    };
  }, [more, shown]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-surface landscape:flex-row">
      <div className="contents landscape:flex landscape:min-w-0 landscape:flex-1 landscape:flex-col">
        {/* Two tidy rows in portrait, each filling the width: where to go, then
            what to do with the sheet. In landscape both dissolve into one
            wrapping row and the buttons get their words back. */}
        <div className="order-1 flex animate-rise-in flex-col gap-2 px-6 pb-3 pt-[max(1.5rem,env(safe-area-inset-top))] motion-reduce:animate-none landscape:flex-row landscape:flex-wrap landscape:items-center landscape:gap-x-6 landscape:gap-y-3 landscape:pb-4">
          <div className="flex gap-2 landscape:contents">
            <button
              type="button"
              data-testid="project-back"
              onClick={onClose}
              className="flex min-h-14 min-w-14 shrink-0 items-center justify-center gap-1 rounded-xl border border-white/25 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none landscape:pl-4 landscape:pr-6"
            >
              <ChevronLeft className="h-5 w-5 shrink-0" strokeWidth={2} />
              <span className="hidden landscape:inline">BACK</span>
            </button>
            <LogTabs
              fill
              tab="project"
              onTab={(tab) => {
                if (tab === "log") {
                  onShowLog();
                }
              }}
            />
          </div>
          {done && listing.images.length > 0 && (
            <div className="flex items-center gap-2 landscape:contents">
              {reviewable.length > 0 && (
                <button
                  type="button"
                  data-testid="project-review-open"
                  disabled={measuring !== undefined}
                  onClick={() => void openReview()}
                  className="flex min-h-14 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl border border-hud-amber px-4 text-base font-bold tabular-nums tracking-[0.12em] text-hud-amber transition active:scale-[0.97] motion-reduce:transition-none landscape:flex-none"
                >
                  <GalleryHorizontal
                    className="h-5 w-5 shrink-0"
                    strokeWidth={2.5}
                  />
                  <span className="truncate">
                    {measuring
                      ? `MEASURING ${measuring.done} / ${measuring.of}`
                      : `REVIEW ${reviewable.length}`}
                  </span>
                </button>
              )}
              {/* The count takes the room a missing REVIEW leaves, so the two
                  toggles stay at the row's right edge either way. */}
              <span
                data-testid="project-count"
                className={`whitespace-nowrap text-sm font-semibold tabular-nums tracking-[0.18em] text-white/60 landscape:order-last landscape:ml-auto landscape:flex-none ${
                  reviewable.length > 0 ? "" : "flex-1"
                }`}
              >
                {count}
                <span
                  className={
                    reviewable.length > 0 ? "hidden landscape:inline" : ""
                  }
                >
                  {count === 1 ? " IMAGE" : " IMAGES"}
                </span>
              </span>
              <button
                type="button"
                data-testid="project-annotated"
                aria-pressed={annotatedOnly}
                onClick={() => {
                  setAnnotatedOnly(!annotatedOnly);
                  setPicked(undefined);
                }}
                className={`flex min-h-14 min-w-14 shrink-0 items-center justify-center gap-2 rounded-xl border text-base font-semibold tracking-[0.12em] transition active:scale-[0.97] motion-reduce:transition-none landscape:px-4 ${
                  annotatedOnly
                    ? "border-hud-amber bg-hud-amber text-surface"
                    : "border-white/25 text-white/90"
                }`}
              >
                <ScanSearch className="h-5 w-5 shrink-0" strokeWidth={2.5} />
                <span className="hidden landscape:inline">ANNOTATED</span>
              </button>
              <button
                type="button"
                data-testid="project-order"
                onClick={() => {
                  setOrder(order === "newest" ? "oldest" : "newest");
                  // A new order is a new sheet: back to its top.
                  setPicked(undefined);
                }}
                className="flex min-h-14 min-w-14 shrink-0 items-center justify-center gap-2 rounded-xl border border-white/25 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none landscape:px-4"
              >
                <Ordered className="h-5 w-5 shrink-0" strokeWidth={2.5} />
                <span className="hidden landscape:inline">
                  {PROJECT_ORDER_TEXT[order]}
                </span>
              </button>
            </div>
          )}
        </div>

        <div className="order-3 flex-1 overflow-y-auto px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          {!active && (
            <span className="block py-4 text-sm font-medium text-white/45">
              Set up Upload to Roboflow to list its project here.
            </span>
          )}
          {active && done && images.length === 0 && (
            <span className="block animate-rise-in py-4 text-sm font-medium text-white/45 motion-reduce:animate-none">
              {listing.images.length === 0
                ? "The project holds no images yet."
                : "No image in the project has anything boxed on it."}
            </span>
          )}
          {slow && (
            <span
              data-testid="project-loading"
              className="block py-4 text-sm font-semibold tracking-[0.18em] text-white/60"
            >
              READING THE PROJECT{" "}
              {listing.total === undefined ? "" : `${read} / ${listing.total}`}
            </span>
          )}
          <div
            ref={sheetRef}
            className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] content-start gap-2"
          >
            {tiles.map((image, index) => {
              const on = image.id === selected?.id;
              const Rated = RATING_ICON[image.rating];
              return (
                <button
                  key={image.id}
                  type="button"
                  data-testid="project-tile"
                  aria-pressed={on}
                  onClick={() => setPicked(image.id)}
                  style={{
                    animationDelay: `${Math.min(index % PROJECT_SHOWN_STEP, PROJECT_STAGGER_TILES) * ROW_ENTER_STAGGER_MS}ms`,
                  }}
                  className={`relative aspect-square animate-rise-in overflow-hidden rounded-xl border-2 bg-white/5 transition-colors motion-reduce:animate-none motion-reduce:transition-none ${
                    on ? "border-hud-amber" : "border-transparent"
                  }`}
                >
                  <Thumbnail image={image} />
                  {kept.has(image.id) && (
                    <span className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-hud-amber text-surface">
                      <Check className="h-4 w-4" strokeWidth={3} />
                    </span>
                  )}
                  <span className="absolute inset-x-0 bottom-0 flex h-6 items-center justify-between bg-surface/70 px-2 text-sm font-semibold uppercase tabular-nums text-white/90">
                    {image.split ?? ""}
                    <Rated
                      className={`h-4 w-4 shrink-0 ${toneOf(image)}`}
                      strokeWidth={2.5}
                    />
                  </span>
                </button>
              );
            })}
            {/* Reaching this draws the next tiles, so nobody pages by hand. */}
            {more && (
              <div
                ref={sheetEnd}
                data-testid="project-sheet-end"
                className="col-span-full h-14"
              />
            )}
          </div>
          {failure && (
            <div className="flex flex-col gap-3 py-4">
              <span
                data-testid="project-failure"
                className="text-sm font-semibold tracking-[0.18em] text-red-500"
              >
                {PROJECT_FAILURE_TEXT[failure]}
              </span>
              <button
                type="button"
                data-testid="project-retry"
                onClick={() => {
                  setListing((before) => ({ ...before, failure: undefined }));
                  setAttempt((tries) => tries + 1);
                }}
                className="min-h-14 rounded-xl border border-white/25 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
              >
                TRY AGAIN
              </button>
            </div>
          )}
        </div>
      </div>

      {selected && (
        <div
          data-testid="project-detail"
          className="order-2 flex flex-col gap-3 border-b border-white/15 px-6 pb-4 landscape:order-none landscape:w-72 landscape:shrink-0 landscape:overflow-y-auto landscape:border-b-0 landscape:border-l landscape:py-5 landscape:pl-5 landscape:pr-[max(1.25rem,env(safe-area-inset-right))]"
        >
          {/* Small beside its text in portrait, so the sheet below keeps most
              of the screen; a tap on the picture gives it the full width. */}
          <div
            className={`flex gap-3 landscape:flex-col ${large ? "flex-col" : ""}`}
          >
            <OpenedPicture
              key={selected.id}
              image={selected}
              large={large}
              onTap={() => setLarge((now) => !now)}
              readUrls={upload?.readProjectImage}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <span className="flex items-baseline justify-between gap-3">
                <span className="whitespace-nowrap text-2xl font-bold tabular-nums leading-none text-white landscape:whitespace-normal landscape:text-3xl">
                  {selected.created === undefined
                    ? "--"
                    : clockFormat.format(selected.created)}
                </span>
                <span
                  className={`flex shrink-0 items-center gap-2 text-base font-bold tracking-[0.14em] ${toneOf(selected)}`}
                >
                  {RATING_TEXT[selected.rating]}
                </span>
              </span>
              <span
                className={`text-sm font-medium text-white/60 landscape:break-words ${large ? "break-words" : "truncate landscape:whitespace-normal"}`}
              >
                {selected.created !== undefined && (
                  <>
                    {dayFormat.format(selected.created)}
                    <br />
                  </>
                )}
                {selected.name ?? selected.id}
              </span>
              <span
                data-testid="project-summary"
                className={`truncate text-sm font-medium uppercase text-white/90 landscape:hidden ${large ? "hidden" : ""}`}
              >
                {[
                  selected.split,
                  ...selected.labels.map(
                    ({ name, count }) => `${name} × ${count}`,
                  ),
                  ...selected.tags,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              <dl
                className={`grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm font-medium landscape:grid ${large ? "grid" : "hidden"}`}
              >
                <dt className="tracking-[0.14em] text-white/45">SPLIT</dt>
                <dd className="uppercase text-white/90">
                  {selected.split ?? "--"}
                </dd>
                <dt className="tracking-[0.14em] text-white/45">LABELS</dt>
                <dd className="break-words text-white/90">
                  {selected.labels.length > 0
                    ? selected.labels
                        .map(({ name, count }) => `${name} × ${count}`)
                        .join(", ")
                    : "--"}
                </dd>
                <dt className="tracking-[0.14em] text-white/45">TAGS</dt>
                <dd className="break-words text-white/90">
                  {selected.tags.length > 0 ? selected.tags.join(", ") : "--"}
                </dd>
              </dl>
            </div>
          </div>
          {/* Two rows in portrait, the verdicts over the tools, since one row
              of six squeezed the words out of their buttons; one stack in the
              landscape column. A crowded row of tools drops its words. */}
          {usable && (
            <div className="flex flex-col gap-2">
              <div className="flex gap-2 empty:hidden landscape:contents">
                {offered.map((rating) => {
                  const Icon = RATING_ICON[rating];
                  return (
                    <button
                      key={rating}
                      type="button"
                      data-testid={`project-rate-${rating}`}
                      disabled={held}
                      onClick={() => rate(rating)}
                      className={`flex min-h-14 min-w-0 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl border text-base font-bold tracking-[0.1em] transition active:scale-[0.97] disabled:opacity-40 motion-reduce:transition-none ${RATE_BUTTON_TONE[rating]}`}
                    >
                      <Icon className="h-5 w-5 shrink-0" strokeWidth={2.5} />
                      {RATING_TEXT[rating]}
                    </button>
                  );
                })}
              </div>
              <div className="flex gap-2 empty:hidden landscape:contents">
                {selected.labels.length > 0 && (
                  <CloseUpButton
                    compact={!wordy}
                    onClick={() =>
                      setCloseUp({ of: selected.id, fromEnd: false })
                    }
                  />
                )}
                {drawable && (
                  <button
                    type="button"
                    data-testid="project-draw"
                    disabled={held}
                    onClick={() => setDrawing(selected.id)}
                    className="flex min-h-14 min-w-14 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-hud-amber text-base font-bold tracking-[0.14em] text-hud-amber transition active:scale-[0.97] disabled:opacity-40 motion-reduce:transition-none"
                  >
                    <PenLine className="h-5 w-5 shrink-0" strokeWidth={2.5} />
                    <span className={wordy ? "" : "hidden landscape:inline"}>
                      DRAW BOXES
                    </span>
                  </button>
                )}
                {selected.labels.length > 0 && (
                  <button
                    type="button"
                    data-testid="project-keep"
                    aria-pressed={kept.has(selected.id)}
                    onClick={() => keep(selected.id, !kept.has(selected.id))}
                    className={`flex min-h-14 min-w-14 flex-1 items-center justify-center gap-2 rounded-xl border border-hud-amber text-base font-bold tracking-[0.14em] transition active:scale-[0.97] motion-reduce:transition-none ${
                      kept.has(selected.id)
                        ? "bg-hud-amber text-surface"
                        : "text-hud-amber"
                    }`}
                  >
                    <Check className="h-5 w-5 shrink-0" strokeWidth={2.5} />
                    <span className={wordy ? "" : "hidden landscape:inline"}>
                      {kept.has(selected.id) ? "KEPT" : "KEEP"}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="project-delete"
                  disabled={held}
                  onClick={remove}
                  className="flex min-h-14 min-w-14 flex-1 items-center justify-center gap-2 rounded-xl border border-red-500/70 text-base font-bold tracking-[0.14em] text-red-500 transition active:scale-[0.97] disabled:opacity-40 motion-reduce:transition-none"
                >
                  <Trash2 className="h-5 w-5 shrink-0" strokeWidth={2.5} />
                  <span className={wordy ? "" : "hidden landscape:inline"}>
                    DELETE
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {upload && selected && drawing === selected.id && (
        <Drawing
          key={selected.id}
          image={selected}
          logged={logged}
          upload={upload}
          saving={sending}
          onSave={annotate}
          onCancel={() => setDrawing(undefined)}
        />
      )}
      {selected && closeUp?.of === selected.id && (
        <CloseUp
          key={selected.id}
          image={selected}
          readUrls={readMeasured}
          fromEnd={closeUp.fromEnd}
          onTurn={turnCloseUp}
          onRemove={usable ? remove : undefined}
          sending={held}
          onClose={() => setCloseUp(undefined)}
        />
      )}
      {reviewing !== undefined && (
        <ProjectReview
          images={reviewOrder}
          index={reviewing}
          total={reviewable.length}
          sending={sending}
          readImage={readMeasured}
          onIndex={setReviewing}
          onRemove={removeReviewed}
          onKeep={keepReviewed}
          onClose={() => {
            // Back on the sheet with the image that was being looked at, and
            // with enough of the sheet drawn to hold it.
            pick(reviewOrder.at(reviewing)?.id);
            setReviewing(undefined);
          }}
        />
      )}
      {toast && (
        <div className="pointer-events-none fixed inset-x-0 top-[max(1.5rem,env(safe-area-inset-top))] z-[70] flex justify-center">
          <span
            // Remounted per message, so a second one in a row drops in again.
            key={toast.text}
            data-testid="project-toast"
            data-failed={toast.failed}
            className={`flex animate-drop-in items-center gap-3 rounded-full border bg-surface/90 px-6 py-3 text-xl font-semibold tracking-[0.2em] motion-reduce:animate-none ${
              toast.failed
                ? "border-red-500/60 text-red-500"
                : "border-hud-amber/60 text-hud-amber"
            }`}
          >
            {toast.failed ? (
              <CloudOff className="h-7 w-7 shrink-0" strokeWidth={2.5} />
            ) : (
              <Check className="h-7 w-7 shrink-0" strokeWidth={2.5} />
            )}
            {toast.text}
          </span>
        </div>
      )}
    </div>
  );
};
