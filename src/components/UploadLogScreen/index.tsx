import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  CloudOff,
  CloudUpload,
  ImagePlus,
  PenLine,
  Trash2,
} from "lucide-react";
import { clamp } from "remeda";
import { BoxCloseUp, CloseUpButton, closeUpsOf } from "@/components/BoxCloseUp";
import { useGridKeys } from "@/utils/useGridKeys";
import { BoxEditor } from "@/components/BoxEditor";
import { PictureImport } from "@/components/PictureImport";
import { ROW_ENTER_STAGGER_MS } from "@/components/DeveloperScreen";
import { LogTabs, ProjectImagesScreen } from "@/components/ProjectImagesScreen";
import type { LogTab } from "@/components/ProjectImagesScreen";
import { RATING_ICON, RATING_TEXT } from "@/components/UploadToast";
import { useSampleUpload } from "@/context/SampleUploadContext";
import { useSettings } from "@/context/SettingsContext";
import type {
  CopyProgress,
  LoggedUpload,
  ProjectAnnotation,
  Rating,
  UploadLogPage,
} from "@/lib/roboflowUpload";
import type { NormalizedBox } from "@/types";
import {
  CONFIDENCE_WORD,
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
  RATE_ORDER,
  DETAIL_FRAME_ASPECT,
  LOG_PAGE_SIZE,
  LOG_STAGGER_TILES,
  RATE_FAILED_TEXT,
  HELD_DELETE_CONFIRM_MESSAGE,
  HELD_SENT_TEXT,
  HELD_TEXT,
  REFUSED_TEXT,
  COPY_DONE_TEXT,
  COPY_STOPPED_TEXT,
  copyConfirmMessage,
} from "./consts";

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

const percentFormat = new Intl.NumberFormat(undefined, { style: "percent" });

const EMPTY_PAGE: UploadLogPage = { entries: [], total: 0 };

/** A logged frame with the address its picture can be drawn from. */
type Frame = LoggedUpload & { url?: string };

/**
 * Where the square frame sits behind its shorter window, as a percentage of
 * the window's height: pulled up far enough to put the focus in the middle,
 * and never so far that the window shows past either edge of the frame.
 */
export const frameOffsetPercent = (focusY: number): number =>
  (clamp(DETAIL_FRAME_ASPECT / 2 - focusY, {
    min: DETAIL_FRAME_ASPECT - 1,
    max: 0,
  }) /
    DETAIL_FRAME_ASPECT) *
  100;

const toneOf = ({ outcome, rating }: LoggedUpload): string => {
  if (outcome === "refused") {
    return "text-red-500";
  }
  if (outcome === "held") {
    return "text-white";
  }
  if (rating === "correct" || rating === "drawn") {
    return "text-hud-amber";
  }
  return rating === "wrong" ? "text-white" : "text-white/60";
};

/**
 * The ratings a frame can be moved to from the log. An unrated one takes a
 * verdict in place; a rated one is uploaded again, which needs the picture
 * kept with it. Either way a verdict needs the file it would attach.
 */
export const ratingsOfferedFor = (
  frame: LoggedUpload,
): Exclude<Rating, "drawn">[] => {
  if (frame.outcome !== "uploaded" || frame.imageId === undefined) {
    return [];
  }
  const movable = frame.rating === "unrated" || frame.original === true;
  return RATE_ORDER.filter(
    (rating) =>
      movable &&
      rating !== frame.rating &&
      (rating === "unrated" || frame.ratings?.[rating] !== undefined),
  );
};

type MarkProps = {
  frame: LoggedUpload;
  className: string;
  strokeWidth: number;
};

/** The icon for how a frame ended: its rating, or that it was refused. */
const Mark = ({ frame, className, strokeWidth }: MarkProps) => {
  if (frame.outcome === "refused") {
    return <CloudOff className={className} strokeWidth={strokeWidth} />;
  }
  // A held frame wears the mark of the one thing left to do to it.
  const Rated = frame.outcome === "held" ? PenLine : RATING_ICON[frame.rating];
  return <Rated className={className} strokeWidth={strokeWidth} />;
};

const labelOf = ({ outcome, rating }: LoggedUpload): string => {
  if (outcome === "held") {
    return HELD_TEXT;
  }
  return outcome === "refused" ? REFUSED_TEXT : RATING_TEXT[rating];
};

/** The boxes a frame is shown with: the ones drawn by hand, if any were. */
const boxesShown = (frame: LoggedUpload): readonly NormalizedBox[] =>
  frame.drawn ?? frame.boxes ?? [];

type PictureProps = {
  frame: Frame;
  /** Outline weight for the detector's boxes, as a Tailwind border class. */
  boxClass: string;
};

/** A frame's picture with what the detector found drawn over it. */
const Picture = ({ frame, boxClass }: PictureProps) => {
  return (
    <>
      {frame.url ? (
        <img
          src={frame.url}
          alt=""
          draggable={false}
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : (
        <span className="absolute inset-0 flex items-center justify-center text-white/30">
          <Mark frame={frame} className="h-8 w-8" strokeWidth={2} />
        </span>
      )}
      {frame.url &&
        boxesShown(frame).map((box, index) => (
          <span
            // Boxes have no identity beyond their place in the list.
            key={index}
            className={`absolute border-hud-amber ${boxClass}`}
            style={{
              left: `${box.xmin * 100}%`,
              top: `${box.ymin * 100}%`,
              width: `${(box.xmax - box.xmin) * 100}%`,
              height: `${(box.ymax - box.ymin) * 100}%`,
            }}
          />
        ))}
    </>
  );
};

type ReadOriginal = (seq: number) => Promise<Blob | undefined>;

/**
 * An address for the full picture kept with a frame, once it is read. One at
 * a time and only for a frame that is opened, since each is a megapixel to
 * decode.
 */
const useFullPicture = (
  frame: LoggedUpload,
  readOriginal: ReadOriginal | undefined,
): string | undefined => {
  const [full, setFull] = useState<string>();
  const seq = frame.original === true ? frame.seq : undefined;
  useEffect(() => {
    if (seq === undefined || !readOriginal) {
      return;
    }
    let cancelled = false;
    let minted: string | undefined;
    void readOriginal(seq).then((image) => {
      if (cancelled || !image) {
        return;
      }
      minted = URL.createObjectURL(image);
      setFull(minted);
    });
    return () => {
      cancelled = true;
      if (minted) {
        URL.revokeObjectURL(minted);
      }
    };
  }, [seq, readOriginal]);
  return full;
};

type OpenedPictureProps = {
  frame: Frame;
  readOriginal?: ReadOriginal;
};

/**
 * The opened frame's picture: the thumbnail at once, then the full picture
 * that was sent, which is what a small distant vehicle has to be judged from.
 * Keyed by frame where it is used, so a new frame starts from its own
 * thumbnail.
 */
const OpenedPicture = ({ frame, readOriginal }: OpenedPictureProps) => {
  const full = useFullPicture(frame, readOriginal);
  return (
    <Picture frame={{ ...frame, url: full ?? frame.url }} boxClass="border-2" />
  );
};

type DrawingProps = OpenedPictureProps & {
  saving: boolean;
  onSave: (boxes: readonly NormalizedBox[]) => void;
  onCancel: () => void;
};

/**
 * The drawing screen over one logged frame. It starts from the boxes already
 * drawn on it and shows the detector's dashed, to be taken one at a time:
 * every box saved here is sent as a patrol vehicle, which not everything a
 * detector boxes is.
 */
const Drawing = ({ frame, readOriginal, ...editor }: DrawingProps) => {
  const full = useFullPicture(frame, readOriginal);
  return (
    <BoxEditor
      src={full ?? frame.url}
      initial={frame.drawn}
      reference={frame.boxes}
      hint={DRAW_HINT}
      {...editor}
    />
  );
};

/**
 * A frame's boxes as an annotation of its picture. The frame is the square
 * the detector scanned, so a picture one unit on a side makes its normalized
 * boxes the pixels they are written in.
 */
export const annotationOf = (frame: LoggedUpload): ProjectAnnotation => ({
  width: 1,
  height: 1,
  boxes: boxesShown(frame).map((box) => ({ ...box, label: "" })),
});

/** Whether a frame has a close-up: something boxed, and its picture kept. */
const closeUpOffered = (frame: LoggedUpload): boolean =>
  frame.original === true && closeUpsOf(annotationOf(frame)).length > 0;

type CloseUpProps = OpenedPictureProps & {
  onTurn: (by: 1 | -1) => void;
  fromEnd: boolean;
  onRemove?: () => void;
  sending: boolean;
  onClose: () => void;
};

/** The close-up over one logged frame, drawn from the picture kept with it. */
const CloseUp = ({ frame, readOriginal, ...viewer }: CloseUpProps) => (
  <BoxCloseUp
    src={useFullPicture(frame, readOriginal)}
    annotation={annotationOf(frame)}
    {...viewer}
  />
);

type UploadLogScreenProps = {
  onClose: () => void;
};

/**
 * Developer screen showing every frame the uploader finished with as a sheet
 * of small pictures, newest first, with the picked one opened beside it. Read
 * a page at a time from the on-device log, and read again whenever the
 * uploader's counts move, since uploads keep landing while settings are open.
 */
export const UploadLogScreen = ({ onClose }: UploadLogScreenProps) => {
  const [tab, setTab] = useState<LogTab>("log");
  const upload = useSampleUpload();
  const readLog = upload?.readLog;
  const uploaded = upload?.uploaded;
  const queued = upload?.queued;
  const [limit, setLimit] = useState(LOG_PAGE_SIZE);
  const [page, setPage] = useState<{ frames: Frame[]; total: number }>();
  const [picked, setPicked] = useState<number>();
  // The frame the drawing screen is open over, if it is.
  const [drawing, setDrawing] = useState<number>();
  // The frame the close-up is open over, if it is.
  const [closeUp, setCloseUp] = useState<{ of: number; fromEnd: boolean }>();
  // Counts the ratings and deletions made here, which change the log without
  // moving either of the uploader's counts the read below otherwise follows.
  const [edits, setEdits] = useState(0);
  // Whether a request to Roboflow is out, and how the last one ended.
  // Whether the opened picture has been tapped up to the panel's full width.
  const [large, setLarge] = useState(false);
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState<{ text: string; failed: boolean }>();
  // A picture taken from the phone's own picker, while it is being drawn on.
  const [adding, setAdding] = useState<File>();
  const pickerRef = useRef<HTMLInputElement>(null);
  const addable = upload?.addPicture !== undefined;
  useEffect(() => {
    if (!toast) {
      return;
    }
    const timer = window.setTimeout(() => {
      setToast(undefined);
    }, LOG_TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);
  // The one owner of every picture address this screen mints, keyed by entry,
  // so a re-read keeps the addresses already on screen instead of swapping
  // each picture for an identical one.
  const urls = useRef(new Map<number, string>());

  useEffect(() => {
    const minted = urls.current;
    return () => {
      for (const url of minted.values()) {
        URL.revokeObjectURL(url);
      }
      minted.clear();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (readLog?.(limit) ?? Promise.resolve(EMPTY_PAGE)).then(
      ({ entries, total }) => {
        if (cancelled) {
          return;
        }
        const minted = urls.current;
        const listed = new Set(entries.map(({ seq }) => seq));
        for (const [seq, url] of minted) {
          if (!listed.has(seq)) {
            URL.revokeObjectURL(url);
            minted.delete(seq);
          }
        }
        const frames = entries.map((entry): Frame => {
          const url =
            minted.get(entry.seq) ??
            (entry.thumbnail && URL.createObjectURL(entry.thumbnail));
          if (url) {
            minted.set(entry.seq, url);
          }
          return { ...entry, url };
        });
        setPage({ frames, total });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [readLog, limit, uploaded, queued, edits]);

  // Frames this phone sent to some other project, which can be sent to the
  // one set now, and how far a run of sending them has got.
  const { roboflowProject } = useSettings();
  const countMissing = upload?.countMissing;
  const [elsewhere, setElsewhere] = useState(0);
  const [copying, setCopying] = useState<CopyProgress>();
  // Counts the runs finished here. Each count asks Roboflow for the whole
  // project, so it is taken on opening and after a run, not on every edit.
  const [copies, setCopies] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void (countMissing?.() ?? Promise.resolve(0)).then((count) => {
      if (!cancelled) {
        setElsewhere(count);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [countMissing, roboflowProject, copies]);

  const frames = page?.frames ?? [];
  const selected = frames.find(({ seq }) => seq === picked) ?? frames[0];
  const sheetRef = useRef<HTMLDivElement>(null);
  useGridKeys({
    grid: sheetRef,
    index: selected ? frames.indexOf(selected) : 0,
    count: frames.length,
    onSelect: (to) => setPicked(frames[to].seq),
    // The close-up turns on the same keys, and the other screens are not the
    // sheet at all.
    enabled:
      tab === "log" &&
      !adding &&
      drawing === undefined &&
      closeUp === undefined,
  });
  const focus = selected && boxesShown(selected)[0];
  const offered = selected && upload?.active ? ratingsOfferedFor(selected) : [];
  const ratable = offered.length > 0;
  // A held frame is only on this phone, so it has no image id to delete by.
  const held = selected?.outcome === "held";
  const deletable =
    selected !== undefined &&
    (held ||
      (selected.outcome === "uploaded" && selected.imageId !== undefined)) &&
    (upload?.active ?? false);
  // Drawn boxes are written in the kept picture's pixels, so one is needed.
  const drawable = deletable && selected.original === true;
  const viewable = selected !== undefined && closeUpOffered(selected);
  // Whether the row of tools is short enough to keep its words in portrait.
  const wordy =
    [viewable, drawable, deletable].filter(Boolean).length <= WORDY_TOOLS_MAX;
  /** The nearest frame that way from the opened one that has a close-up. */
  const closeUpNear = (by: 1 | -1) => {
    const from = frames.findIndex(({ seq }) => seq === selected?.seq);
    const within = by > 0 ? frames.slice(from + 1) : frames.slice(0, from);
    return by > 0
      ? within.find(closeUpOffered)
      : within.findLast(closeUpOffered);
  };
  const turnCloseUp = (by: 1 | -1) => {
    const to = closeUpNear(by);
    if (to) {
      setPicked(to.seq);
      setCloseUp({ of: to.seq, fromEnd: by < 0 });
    }
  };
  /** Runs one request, then says how it ended and reads the log again. */
  const send = (sent: Promise<void>) => {
    setSending(true);
    void sent.then(() => {
      setSending(false);
      setEdits((count) => count + 1);
    });
  };
  const rate = (rating: Exclude<Rating, "drawn">) => {
    if (!upload || !selected) {
      return;
    }
    send(
      upload.rateLogged(selected, rating).then((outcome) => {
        const done = outcome === "rated" || outcome === "requeued";
        setToast({
          text: done ? RATE_DONE_TEXT[outcome] : RATE_FAILED_TEXT,
          failed: !done,
        });
      }),
    );
  };
  const annotate = (boxes: readonly NormalizedBox[]) => {
    if (!upload || !selected) {
      return;
    }
    send(
      upload.annotateLogged(selected, boxes).then((outcome) => {
        const done = outcome === "rated" || outcome === "requeued";
        const sent = held ? HELD_SENT_TEXT : done && DRAW_DONE_TEXT[outcome];
        setToast({
          text: done && sent ? sent : DRAW_FAILED_TEXT,
          failed: !done,
        });
        // Left open on a failure, so the boxes are there to send again.
        if (done) {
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
        held ? HELD_DELETE_CONFIRM_MESSAGE : DELETE_CONFIRM_MESSAGE,
      )
    ) {
      return;
    }
    // A close-up open over the frame moves on to its neighbor, or closes.
    const onward = closeUp && (closeUpNear(1) ?? closeUpNear(-1));
    send(
      upload.deleteLogged(selected).then((failure) => {
        if (!failure && closeUp) {
          setPicked(onward?.seq);
          setCloseUp(onward && { of: onward.seq, fromEnd: false });
        }
        setToast({
          text: failure ? DELETE_FAILED_TEXT : DELETED_TEXT,
          failed: failure !== undefined,
        });
      }),
    );
  };

  const copy = () => {
    if (
      !upload ||
      copying ||
      !window.confirm(copyConfirmMessage(elsewhere, roboflowProject))
    ) {
      return;
    }
    setCopying({ copied: 0, skipped: 0, of: elsewhere });
    void upload.copyLog(setCopying).then(({ copied, skipped, failure }) => {
      setCopying(undefined);
      setCopies((count) => count + 1);
      setEdits((count) => count + 1);
      setToast({
        text: failure
          ? COPY_STOPPED_TEXT
          : `${COPY_DONE_TEXT} ${copied}${skipped > 0 ? `, SKIPPED ${skipped}` : ""}`,
        failed: failure !== undefined,
      });
    });
  };

  if (tab === "project") {
    return (
      <ProjectImagesScreen onClose={onClose} onShowLog={() => setTab("log")} />
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-surface landscape:flex-row">
      {/* One column beside the opened frame in landscape. In portrait it
          dissolves, so the opened frame can sit between its two halves. */}
      <div className="contents landscape:flex landscape:min-w-0 landscape:flex-1 landscape:flex-col">
        {/* The same two rows the Project tab has in portrait: where to go,
            then what there is to do. In landscape both dissolve into one
            wrapping row and BACK gets its word back. */}
        <div className="order-1 flex animate-rise-in flex-col gap-2 px-6 pb-3 pt-[max(1.5rem,env(safe-area-inset-top))] motion-reduce:animate-none landscape:flex-row landscape:flex-wrap landscape:items-center landscape:gap-x-6 landscape:gap-y-3 landscape:pb-4">
          <div className="flex gap-2 landscape:contents">
            <button
              type="button"
              data-testid="upload-log-back"
              onClick={onClose}
              className="flex min-h-14 min-w-14 shrink-0 items-center justify-center gap-1 rounded-xl border border-white/25 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none landscape:pl-4 landscape:pr-6"
            >
              <ChevronLeft className="h-5 w-5 shrink-0" strokeWidth={2} />
              <span className="hidden landscape:inline">BACK</span>
            </button>
            <LogTabs fill tab="log" onTab={setTab} />
          </div>
          {((page && page.total > 0) ||
            elsewhere > 0 ||
            copying ||
            addable) && (
            <div className="flex min-h-8 items-center gap-2 landscape:contents">
              {addable && (
                <button
                  type="button"
                  data-testid="upload-log-add"
                  onClick={() => pickerRef.current?.click()}
                  className="flex min-h-14 shrink-0 items-center justify-center gap-2 rounded-xl border border-white/25 px-4 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
                >
                  <ImagePlus className="h-5 w-5 shrink-0" strokeWidth={2} />
                  ADD PICTURE
                  <input
                    ref={pickerRef}
                    type="file"
                    accept="image/*"
                    data-testid="upload-log-picker"
                    className="hidden"
                    onClick={(event) => event.stopPropagation()}
                    onChange={({ currentTarget }) => {
                      setAdding(currentTarget.files?.[0]);
                      // Cleared so picking the same picture again still fires.
                      currentTarget.value = "";
                    }}
                  />
                </button>
              )}
              {(elsewhere > 0 || copying) && (
                <button
                  type="button"
                  data-testid="upload-log-copy"
                  disabled={copying !== undefined}
                  onClick={copy}
                  className="flex min-h-14 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl border border-hud-amber px-4 text-base font-bold tabular-nums tracking-[0.1em] text-hud-amber transition active:scale-[0.97] disabled:opacity-60 motion-reduce:transition-none landscape:flex-none"
                >
                  <CloudUpload className="h-5 w-5 shrink-0" strokeWidth={2.5} />
                  <span className="truncate">
                    {copying
                      ? `${copying.copied + copying.skipped} / ${copying.of}`
                      : `UPLOAD ${elsewhere} HERE`}
                  </span>
                </button>
              )}
              {page && page.total > 0 && (
                <span className="ml-auto whitespace-nowrap text-sm font-semibold tabular-nums tracking-[0.18em] text-white/60">
                  {page.total} {page.total === 1 ? "FRAME" : "FRAMES"}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="order-3 flex-1 overflow-y-auto px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          {page && frames.length === 0 && (
            <span className="block animate-rise-in py-4 text-sm font-medium text-white/45 motion-reduce:animate-none">
              Nothing has been sent to Roboflow from this device yet.
            </span>
          )}
          <div
            ref={sheetRef}
            className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] content-start gap-2"
          >
            {frames.map((frame, index) => {
              const on = frame.seq === selected?.seq;
              return (
                <button
                  key={frame.seq}
                  type="button"
                  data-testid="upload-log-tile"
                  aria-pressed={on}
                  onClick={() => setPicked(frame.seq)}
                  style={{
                    animationDelay: `${Math.min(index % LOG_PAGE_SIZE, LOG_STAGGER_TILES) * ROW_ENTER_STAGGER_MS}ms`,
                  }}
                  className={`relative aspect-square animate-rise-in overflow-hidden rounded-xl border-2 bg-white/5 transition-colors motion-reduce:animate-none motion-reduce:transition-none ${
                    on ? "border-hud-amber" : "border-transparent"
                  }`}
                >
                  <Picture frame={frame} boxClass="border" />
                  <span className="absolute inset-x-0 bottom-0 flex h-6 items-center justify-between bg-surface/70 px-2 text-sm font-semibold tabular-nums text-white/90">
                    {clockFormat.format(frame.at)}
                    <Mark
                      frame={frame}
                      className={`h-4 w-4 shrink-0 ${toneOf(frame)}`}
                      strokeWidth={2.5}
                    />
                  </span>
                </button>
              );
            })}
            {page && frames.length < page.total && (
              <button
                type="button"
                data-testid="upload-log-older"
                onClick={() => setLimit((shown) => shown + LOG_PAGE_SIZE)}
                className="col-span-full min-h-14 rounded-xl border border-white/25 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
              >
                SHOW OLDER
              </button>
            )}
          </div>
        </div>
      </div>

      {selected && (
        <div
          data-testid="upload-log-detail"
          className="order-2 flex flex-col gap-3 border-b border-white/15 px-6 pb-4 landscape:order-none landscape:w-72 landscape:shrink-0 landscape:overflow-y-auto landscape:border-b-0 landscape:border-l landscape:py-5 landscape:pl-5 landscape:pr-[max(1.25rem,env(safe-area-inset-right))]"
        >
          {/* Small beside its text in portrait, so the sheet below keeps most
              of the screen; a tap on the picture gives it the full width. */}
          <div
            className={`flex gap-3 landscape:flex-col ${large ? "flex-col" : ""}`}
          >
            <div
              key={selected.seq}
              data-testid="upload-log-picture-box"
              onClick={() => setLarge((now) => !now)}
              style={{ aspectRatio: `1 / ${DETAIL_FRAME_ASPECT}` }}
              className={`relative shrink-0 animate-swap-in overflow-hidden rounded-xl bg-white/5 motion-reduce:animate-none landscape:w-full ${
                large ? "w-full" : "w-36"
              }`}
            >
              <div
                style={{
                  top: `${frameOffsetPercent(
                    focus ? (focus.ymin + focus.ymax) / 2 : 0.5,
                  )}%`,
                }}
                className="absolute inset-x-0 aspect-square"
              >
                <OpenedPicture
                  key={selected.seq}
                  frame={selected}
                  readOriginal={upload?.readOriginal}
                />
              </div>
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-1 landscape:gap-2">
              <span className="flex items-baseline justify-between gap-3">
                <span className="whitespace-nowrap text-2xl font-bold tabular-nums leading-none text-white landscape:whitespace-normal landscape:text-3xl">
                  {clockFormat.format(selected.at)}
                </span>
                <span
                  className={`flex shrink-0 items-center gap-2 text-base font-bold tracking-[0.14em] ${toneOf(selected)}`}
                >
                  <Mark
                    frame={selected}
                    className="h-5 w-5 shrink-0"
                    strokeWidth={2.5}
                  />
                  {labelOf(selected)}
                </span>
              </span>
              {selected.confidence !== undefined && (
                <span
                  data-testid="upload-log-confidence"
                  className="text-base font-bold tabular-nums tracking-[0.14em] text-white/90"
                >
                  {percentFormat.format(selected.confidence)} {CONFIDENCE_WORD}
                </span>
              )}
              <span
                className={`text-sm font-medium text-white/60 landscape:whitespace-normal landscape:break-words ${large ? "break-words" : "truncate"}`}
              >
                {dayFormat.format(selected.at)} · {selected.project}
                <br />
                {selected.name}
              </span>
            </div>
          </div>
          {/* Two rows in portrait, the verdicts over the tools, since one row
              of six squeezed the words out of their buttons; one stack in the
              landscape column. A crowded row of tools drops its words. */}
          {(ratable || viewable || drawable || deletable) && (
            <div className="flex flex-col gap-2 landscape:mt-auto">
              <div className="flex gap-2 empty:hidden landscape:contents">
                {offered.map((rating) => {
                  const Icon = RATING_ICON[rating];
                  return (
                    <button
                      key={rating}
                      type="button"
                      data-testid={`upload-log-rate-${rating}`}
                      disabled={sending}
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
                {viewable && (
                  <CloseUpButton
                    compact={!wordy}
                    onClick={() =>
                      setCloseUp({ of: selected.seq, fromEnd: false })
                    }
                  />
                )}
                {drawable && (
                  <button
                    type="button"
                    data-testid="upload-log-draw"
                    disabled={sending}
                    onClick={() => setDrawing(selected.seq)}
                    className="flex min-h-14 min-w-14 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-hud-amber text-base font-bold tracking-[0.14em] text-hud-amber transition active:scale-[0.97] disabled:opacity-40 motion-reduce:transition-none"
                  >
                    <PenLine className="h-5 w-5 shrink-0" strokeWidth={2.5} />
                    <span className={wordy ? "" : "hidden landscape:inline"}>
                      DRAW BOXES
                    </span>
                  </button>
                )}
                {deletable && (
                  <button
                    type="button"
                    data-testid="upload-log-delete"
                    disabled={sending}
                    onClick={remove}
                    className="flex min-h-14 min-w-14 flex-1 items-center justify-center gap-2 rounded-xl border border-red-500/70 text-base font-bold tracking-[0.14em] text-red-500 transition active:scale-[0.97] disabled:opacity-40 motion-reduce:transition-none"
                  >
                    <Trash2 className="h-5 w-5 shrink-0" strokeWidth={2.5} />
                    <span className={wordy ? "" : "hidden landscape:inline"}>
                      DELETE
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
      {adding && (
        <PictureImport
          file={adding}
          onClose={() => {
            setAdding(undefined);
          }}
        />
      )}
      {selected && drawing === selected.seq && (
        <Drawing
          key={selected.seq}
          frame={selected}
          readOriginal={upload?.readOriginal}
          saving={sending}
          onSave={annotate}
          onCancel={() => setDrawing(undefined)}
        />
      )}
      {selected && closeUp?.of === selected.seq && (
        <CloseUp
          key={selected.seq}
          frame={selected}
          readOriginal={upload?.readOriginal}
          fromEnd={closeUp.fromEnd}
          onTurn={turnCloseUp}
          onRemove={deletable ? remove : undefined}
          sending={sending}
          onClose={() => setCloseUp(undefined)}
        />
      )}
      {toast && (
        <div className="pointer-events-none fixed inset-x-0 top-[max(1.5rem,env(safe-area-inset-top))] z-20 flex justify-center">
          <span
            // Remounted per message, so a second one in a row drops in again.
            key={toast.text}
            data-testid="upload-log-toast"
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
