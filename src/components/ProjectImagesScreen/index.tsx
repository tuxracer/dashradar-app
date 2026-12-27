import { useEffect, useState } from "react";
import { ArrowUpRight, ChevronLeft, ImageOff } from "lucide-react";
import { ROW_ENTER_STAGGER_MS } from "@/components/DeveloperScreen";
import { RATING_ICON, RATING_TEXT } from "@/components/UploadToast";
import { useSampleUpload } from "@/context/SampleUploadContext";
import { PROJECT_PAGE_SIZE } from "@/lib/roboflowUpload";
import type {
  ProjectImage,
  ProjectImageUrls,
  UploadFailure,
} from "@/lib/roboflowUpload";
import {
  LOG_TABS,
  NO_ADDRESS_TEXT,
  PROBE_BLOCKED_TEXT,
  PROBE_LOADED_TEXT,
  PROJECT_FAILURE_TEXT,
  PROJECT_LOADING_DELAY_MS,
  PROJECT_STAGGER_TILES,
} from "./consts";
import type { LogTab } from "./consts";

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
  onTab: (tab: LogTab) => void;
};

/** The switch between this device's log and the whole project. */
export const LogTabs = ({ tab, onTab }: LogTabsProps) => (
  <div className="flex gap-2">
    {LOG_TABS.map(({ tab: each, label }) => (
      <button
        key={each}
        type="button"
        data-testid={`log-tab-${each}`}
        aria-pressed={each === tab}
        onClick={() => onTab(each)}
        className={`min-h-14 rounded-xl px-4 text-base font-semibold tracking-[0.12em] transition-colors motion-reduce:transition-none ${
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
 * A project image's picture, straight from Roboflow. Asked for with CORS,
 * which this app's cross-origin isolation requires of anything it embeds, and
 * swapped for a mark when Roboflow will not serve it that way.
 */
const Thumbnail = ({ image }: ThumbnailProps) => {
  const [failed, setFailed] = useState(false);
  return image.thumbnail && !failed ? (
    <img
      src={image.thumbnail}
      crossOrigin="anonymous"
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
  readUrls?: (id: string) => Promise<ProjectImageUrls | undefined>;
};

/**
 * The opened image's picture. It tries the addresses Roboflow itself gives
 * for the image before the one built from the listing, and when none of them
 * loads it says what each came to, since a wrong address and a refused
 * cross-origin request leave the same blank square. Under the picture it
 * links each address it tried. Keyed by image where it is used.
 */
const OpenedPicture = ({ image, readUrls }: OpenedPictureProps) => {
  const [candidates, setCandidates] = useState<string[]>();
  const [failed, setFailed] = useState(0);
  const [report, setReport] = useState<string[]>();
  const { id, thumbnail } = image;

  useEffect(() => {
    let cancelled = false;
    void (readUrls?.(id) ?? Promise.resolve(undefined)).then((urls) => {
      if (!cancelled) {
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
  return (
    <>
      <div className="relative aspect-square max-h-[40vh] w-full shrink-0 animate-swap-in overflow-hidden rounded-xl bg-white/5 motion-reduce:animate-none landscape:max-h-none">
        {current ? (
          <img
            key={current}
            src={current}
            crossOrigin="anonymous"
            alt=""
            draggable={false}
            data-testid="project-picture"
            onError={() => setFailed((count) => count + 1)}
            className="absolute inset-0 h-full w-full object-contain"
          />
        ) : (
          <span className="absolute inset-0 flex items-center justify-center text-white/30">
            <ImageOff className="h-8 w-8" strokeWidth={2} />
          </span>
        )}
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
      {/* Every address tried, as links: opened in the browser itself, one
          shows whether the picture exists apart from whether this app may
          embed it. */}
      {candidates?.map((url) => (
        <a
          key={url}
          href={url}
          target="_blank"
          rel="noreferrer"
          data-testid="project-picture-link"
          className="flex min-h-14 shrink-0 items-center justify-between gap-3 rounded-xl border border-white/25 px-4 text-sm font-semibold text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
        >
          <span className="min-w-0 break-all">{shortAddress(url)}</span>
          <ArrowUpRight className="h-5 w-5 shrink-0" strokeWidth={2.5} />
        </a>
      ))}
    </>
  );
};

const toneOf = ({ rating }: ProjectImage): string => {
  if (rating === "correct" || rating === "drawn") {
    return "text-hud-amber";
  }
  return rating === "wrong" ? "text-white" : "text-white/60";
};

/** What has been read of the project so far. */
type Listing = {
  images: ProjectImage[];
  total?: number;
  /** Pages read, so the screen can tell a page it is waiting on. */
  pages: number;
  /** Whether Roboflow has no more to give. */
  done: boolean;
  failure?: UploadFailure;
};

const EMPTY_LISTING: Listing = { images: [], pages: 0, done: false };

type ProjectImagesScreenProps = {
  onClose: () => void;
  /** Back to this device's own log. */
  onShowLog: () => void;
};

/**
 * Developer screen listing every image in the Roboflow project, whoever sent
 * it, a page at a time straight from Roboflow. Unlike the upload log it holds
 * nothing on the device, so it needs a connection and reads again each time it
 * is opened.
 */
export const ProjectImagesScreen = ({
  onClose,
  onShowLog,
}: ProjectImagesScreenProps) => {
  const upload = useSampleUpload();
  const readProject = upload?.readProject;
  const active = upload?.active ?? false;
  const [listing, setListing] = useState(EMPTY_LISTING);
  const [wanted, setWanted] = useState(1);
  // Bumped to ask again for a page that failed.
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<string>();

  useEffect(() => {
    if (!readProject || !active) {
      return;
    }
    let cancelled = false;
    const offset = (wanted - 1) * PROJECT_PAGE_SIZE;
    void readProject(offset, PROJECT_PAGE_SIZE).then((page) => {
      if (cancelled) {
        return;
      }
      setListing((before) => {
        if ("failure" in page) {
          return { ...before, failure: page.failure };
        }
        // By id, so a page read twice cannot list an image twice.
        const held = new Set(before.images.map(({ id }) => id));
        return {
          images: [
            ...before.images,
            ...page.images.filter(({ id }) => !held.has(id)),
          ],
          total: page.total ?? before.total,
          pages: wanted,
          done: page.images.length < PROJECT_PAGE_SIZE,
        };
      });
    });
    return () => {
      cancelled = true;
    };
  }, [readProject, active, wanted, attempt]);

  const waiting =
    active && listing.pages < wanted && listing.failure === undefined;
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

  const { images, total, failure, done } = listing;
  const selected = images.find(({ id }) => id === picked) ?? images[0];
  const more = !done && images.length > 0 && failure === undefined;
  const count = total ?? images.length;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-surface landscape:flex-row">
      <div className="contents landscape:flex landscape:min-w-0 landscape:flex-1 landscape:flex-col">
        <div className="order-1 flex animate-rise-in flex-wrap items-center gap-x-6 gap-y-3 px-6 pb-4 pt-[max(1.5rem,env(safe-area-inset-top))] motion-reduce:animate-none">
          <button
            type="button"
            data-testid="project-back"
            onClick={onClose}
            className="flex min-h-14 items-center gap-1 rounded-xl border border-white/25 pl-4 pr-6 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
          >
            <ChevronLeft className="h-5 w-5 shrink-0" strokeWidth={2} />
            BACK
          </button>
          <LogTabs
            tab="project"
            onTab={(tab) => {
              if (tab === "log") {
                onShowLog();
              }
            }}
          />
          {count > 0 && (
            <span
              data-testid="project-count"
              className="ml-auto text-sm font-semibold tabular-nums tracking-[0.18em] text-white/60"
            >
              {count} {count === 1 ? "IMAGE" : "IMAGES"}
            </span>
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
              The project holds no images yet.
            </span>
          )}
          {slow && (
            <span
              data-testid="project-loading"
              className="block py-4 text-sm font-semibold tracking-[0.18em] text-white/60"
            >
              READING THE PROJECT
            </span>
          )}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] content-start gap-2">
            {images.map((image, index) => {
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
                    animationDelay: `${Math.min(index % PROJECT_PAGE_SIZE, PROJECT_STAGGER_TILES) * ROW_ENTER_STAGGER_MS}ms`,
                  }}
                  className={`relative aspect-square animate-rise-in overflow-hidden rounded-xl border-2 bg-white/5 transition-colors motion-reduce:animate-none motion-reduce:transition-none ${
                    on ? "border-hud-amber" : "border-transparent"
                  }`}
                >
                  <Thumbnail image={image} />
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
            {more && (
              <button
                type="button"
                data-testid="project-more"
                disabled={waiting}
                onClick={() => setWanted((pages) => pages + 1)}
                className="col-span-full min-h-14 rounded-xl border border-white/25 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] disabled:opacity-40 motion-reduce:transition-none"
              >
                SHOW MORE
              </button>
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
          <OpenedPicture
            key={selected.id}
            image={selected}
            readUrls={upload?.readProjectImageUrls}
          />
          <span className="flex items-baseline justify-between gap-3">
            <span className="text-3xl font-bold tabular-nums leading-none text-white">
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
          <span className="break-words text-sm font-medium text-white/60">
            {selected.created !== undefined && (
              <>
                {dayFormat.format(selected.created)}
                <br />
              </>
            )}
            {selected.name ?? selected.id}
          </span>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm font-medium">
            <dt className="tracking-[0.14em] text-white/45">SPLIT</dt>
            <dd className="uppercase text-white/90">
              {selected.split ?? "--"}
            </dd>
            <dt className="tracking-[0.14em] text-white/45">LABELS</dt>
            <dd className="break-words text-white/90">
              {selected.labels.length > 0 ? selected.labels.join(", ") : "--"}
            </dd>
            <dt className="tracking-[0.14em] text-white/45">TAGS</dt>
            <dd className="break-words text-white/90">
              {selected.tags.length > 0 ? selected.tags.join(", ") : "--"}
            </dd>
          </dl>
        </div>
      )}
    </div>
  );
};
