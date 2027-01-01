import { useRef } from "react";
import type { ReactNode } from "react";
import { track } from "@vercel/analytics";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { SliderRow } from "@/components/SliderRow";
import { ToggleRow } from "@/components/ToggleRow";
import { useSampleUpload } from "@/context/SampleUploadContext";
import type { SampleUploadContextValue } from "@/context/SampleUploadContext";
import { useSettings } from "@/context/SettingsContext";
import { useVideoSource } from "@/context/VideoSourceContext";
import { resetAppData } from "@/lib/resetAppData";
import { SCENE_FOV_DEG_MAX, SCENE_FOV_DEG_MIN } from "@/lib/scenePlacement";
import { DEVELOPER_OPTIONS_OFF } from "@/lib/settingsStore";
import {
  DEVELOPER_GROUPS,
  RESET_CONFIRM_MESSAGE,
  RESTART_COLLECTION_MESSAGE,
  ROW_ENTER_STAGGER_MS,
  UNGROUPED_TITLE,
  VIEW_MODE_OPTIONS,
} from "./consts";

export * from "./consts";

/**
 * Wipes every client-side store behind a confirm, then reloads whatever
 * happened: resetAppData reports that the clearing pass ran, not that every
 * store was writable, and a launch on partially cleared state is still closer
 * to first run than staying on this one.
 */
const handleReset = () => {
  if (!window.confirm(RESET_CONFIRM_MESSAGE)) {
    return;
  }
  // Before the clearing pass rather than after: the reload can cut an in-flight
  // request, so the pass is the widest window this event gets. It is also the
  // only thing separating a fresh install from a wiped one in the funnel.
  track("reset");
  void resetAppData().finally(() => window.location.reload());
};

/** Where the Roboflow uploads stand, as one line under the fields. */
const uploadStatus = (upload: SampleUploadContextValue | undefined): string => {
  if (!upload?.active) {
    return "Needs a project and an API key.";
  }
  if (upload.failure === "unauthorized") {
    return "Roboflow refused the API key.";
  }
  if (upload.failure === "not-found") {
    return "Roboflow has no such project.";
  }
  if (upload.queued > 0) {
    return upload.failure
      ? `${upload.queued} waiting for a connection.`
      : `${upload.queued} uploading.`;
  }
  return `${upload.uploaded} uploaded since launch.`;
};

/** Where the collection stands, as one line under the goal. */
const collectionStatus = (count: number, goal: number): string =>
  count >= goal
    ? `${count} of ${goal} collected, goal reached.`
    : `${count} of ${goal} collected, ${goal - count} to go.`;

const TEXT_FIELD_CLASS =
  "h-14 w-full rounded-xl border border-white/25 bg-transparent px-4 text-base font-medium text-white/90 placeholder:text-white/30 focus:border-hud-amber focus:outline-none";

type DeveloperScreenProps = {
  onClose: () => void;
  /**
   * Opens the model picker. Owned by the settings panel rather than by this
   * screen, so backing out of the picker lands here instead of dismissing both
   * and so one component keeps the whole screen stack.
   */
  onOpenModel: () => void;
  /** Opens the remote scanning screen, on the same stack. */
  onOpenRemote: () => void;
};

/**
 * Full-screen home for the developer options. Nothing here is meant for someone
 * driving, so the rows use this codebase's words rather than plain ones. The
 * master switch is the top row and hides the rest; it is the same flag the
 * settings store gates on, so flipping it off stops those rows applying rather
 * than merely hiding them. Detection model is ungated, since the picker reloads.
 */
export const DeveloperScreen = ({
  onClose,
  onOpenModel,
  onOpenRemote,
}: DeveloperScreenProps) => {
  const {
    developerOptions,
    toggleDeveloperOptions,
    showDebug,
    toggleShowDebug,
    throttleInference,
    toggleThrottleInference,
    sceneChangeGate,
    toggleSceneChangeGate,
    viewMode,
    setViewMode,
    confidenceThreshold,
    setConfidenceThreshold,
    sceneFov,
    setSceneFov,
    roundTripIndicator,
    toggleRoundTripIndicator,
    scanIntervalIndicator,
    resolutionIndicator,
    showSecondLook,
    toggleShowSecondLook,
    fourKStream,
    toggleFourKStream,
    secondLook,
    toggleSecondLook,
    sweepScan,
    toggleScanIntervalIndicator,
    toggleResolutionIndicator,
    toggleSweepScan,
    cameraPreview,
    toggleCameraPreview,
    voting,
    toggleVoting,
    rawConfidence,
    toggleRawConfidence,
    consoleDiagnostics,
    toggleConsoleDiagnostics,
    saveDetections,
    toggleSaveDetections,
    saveRejectedLooks,
    toggleSaveRejectedLooks,
    tapToSaveFrame,
    toggleTapToSaveFrame,
    tapSaveUnasked,
    toggleTapSaveUnasked,
    roboflowUpload,
    toggleRoboflowUpload,
    roboflowProject,
    setRoboflowProject,
    roboflowApiKey,
    setRoboflowApiKey,
    profileOperations,
    toggleProfileOperations,
    collectionGoal,
    collectionCount,
    setCollectionGoal,
    restartCollection,
  } = useSettings();
  const upload = useSampleUpload();
  const { source, setVideoFile, clearVideoFile } = useVideoSource();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Built as a list so each row carries its own entrance delay without the
  // numbering being written out by hand. Flipping the master switch is the tap
  // this stagger answers.
  const rows: readonly { key: string; row: ReactNode }[] = [
    {
      key: "model",
      row: (
        <button
          type="button"
          data-testid="open-model-screen"
          onClick={onOpenModel}
          className="flex min-h-16 items-center justify-between gap-6 py-4 text-left"
        >
          <span className="flex flex-col gap-1">
            <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
              Detection model
            </span>
            <span className="text-sm font-medium text-white/45">
              Sets what the app looks for on the road.
            </span>
          </span>
          {/* No model name here. A checkpoint's name is a repo slug, far too
              long for what is left of a row, and it wrapped over two lines to
              say something the screen behind this row says properly. */}
          <ChevronRight
            className="h-5 w-5 shrink-0 text-white/60"
            strokeWidth={2}
          />
        </button>
      ),
    },
    {
      key: "showDebug",
      row: (
        <ToggleRow
          label="Debug overlay"
          description="Shows timing and detection diagnostics."
          on={showDebug}
          onToggle={toggleShowDebug}
        />
      ),
    },
    {
      key: "profileOperations",
      row: (
        <ToggleRow
          label="Profile operations"
          description="Times each model operation from the next launch."
          on={profileOperations}
          onToggle={toggleProfileOperations}
        />
      ),
    },
    {
      key: "consoleDiagnostics",
      row: (
        <ToggleRow
          label="Console diagnostics"
          description="Mirrors the detection log to the browser console."
          on={consoleDiagnostics}
          onToggle={toggleConsoleDiagnostics}
        />
      ),
    },
    {
      key: "roundTripIndicator",
      row: (
        <ToggleRow
          label="Round-trip"
          description="Shows the last scan time in the status bar."
          on={roundTripIndicator}
          onToggle={toggleRoundTripIndicator}
        />
      ),
    },
    {
      key: "scanIntervalIndicator",
      row: (
        <ToggleRow
          label="Scan interval"
          description="Shows the time between scans in the status bar."
          on={scanIntervalIndicator}
          onToggle={toggleScanIntervalIndicator}
        />
      ),
    },
    {
      key: "showSecondLook",
      row: (
        <ToggleRow
          label="Show second look"
          description="Fills the screen with each second look as the model reads it."
          on={showSecondLook}
          onToggle={toggleShowSecondLook}
        />
      ),
    },
    {
      key: "resolutionIndicator",
      row: (
        <ToggleRow
          label="Resolution"
          description="Shows the camera feed's size in the status bar."
          on={resolutionIndicator}
          onToggle={toggleResolutionIndicator}
        />
      ),
    },
    {
      key: "rawConfidence",
      row: (
        <ToggleRow
          label="Raw confidence"
          description="Shows the model score in a corner of the screen."
          on={rawConfidence}
          onToggle={toggleRawConfidence}
        />
      ),
    },
    {
      key: "cameraPreview",
      row: (
        <ToggleRow
          label="Camera preview"
          description="Shows the live feed being scanned."
          on={cameraPreview}
          onToggle={toggleCameraPreview}
        />
      ),
    },
    {
      key: "saveDetections",
      row: (
        <ToggleRow
          label="Save detections"
          description="Saves each detection's frame for training."
          on={saveDetections}
          onToggle={toggleSaveDetections}
        />
      ),
    },
    {
      key: "saveRejectedLooks",
      row: (
        <ToggleRow
          label="Save rejected looks"
          description="Saves each second look that found nothing."
          on={saveRejectedLooks}
          onToggle={toggleSaveRejectedLooks}
        />
      ),
    },
    {
      key: "tapToSaveFrame",
      row: (
        <ToggleRow
          label="Tap to save frame"
          description="Saves the frame in view on a tap anywhere."
          on={tapToSaveFrame}
          onToggle={toggleTapToSaveFrame}
        />
      ),
    },
    ...(tapToSaveFrame
      ? [
          {
            key: "tapSaveUnasked",
            row: (
              <div className="animate-rise-in motion-reduce:animate-none">
                <ToggleRow
                  label="Save taps without asking"
                  description="Keeps a tapped frame without the Voting question."
                  on={tapSaveUnasked}
                  onToggle={toggleTapSaveUnasked}
                />
              </div>
            ),
          },
        ]
      : []),
    {
      key: "roboflowUpload",
      row: (
        <ToggleRow
          label="Upload to Roboflow"
          description="Sends saved frames to Roboflow, not to downloads."
          on={roboflowUpload}
          onToggle={toggleRoboflowUpload}
        />
      ),
    },
    ...(roboflowUpload
      ? [
          {
            key: "roboflowTarget",
            row: (
              <div className="flex animate-rise-in flex-col gap-3 py-4 motion-reduce:animate-none">
                <input
                  type="text"
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={roboflowProject}
                  onChange={(event) => setRoboflowProject(event.target.value)}
                  placeholder="workspace/project"
                  aria-label="Roboflow project"
                  className={TEXT_FIELD_CLASS}
                />
                <input
                  type="password"
                  autoComplete="off"
                  value={roboflowApiKey}
                  onChange={(event) => setRoboflowApiKey(event.target.value)}
                  placeholder="Private API key"
                  aria-label="Roboflow API key"
                  className={TEXT_FIELD_CLASS}
                />
                <span
                  data-testid="roboflow-status"
                  className="text-sm font-medium text-white/45"
                >
                  {uploadStatus(upload)}
                </span>
              </div>
            ),
          },
        ]
      : []),
    {
      key: "voting",
      row: (
        <ToggleRow
          label="Voting"
          description={
            voting && !upload?.active
              ? "Asks nothing until Upload to Roboflow is set up."
              : "Asks whether each detection was right."
          }
          on={voting}
          onToggle={toggleVoting}
        />
      ),
    },
    {
      key: "collectionGoal",
      row: (
        <div className="flex flex-col gap-3 py-4">
          <label className="flex min-h-14 items-center justify-between gap-6">
            <span className="flex flex-col gap-1">
              <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
                Collection goal
              </span>
              <span className="text-sm font-medium text-white/45">
                {collectionGoal > 0 && !upload?.active
                  ? "Counts nothing until Upload to Roboflow is set up."
                  : "Counts detections marked right toward a target."}
              </span>
            </span>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="off"
              data-testid="collection-goal-input"
              value={collectionGoal > 0 ? collectionGoal : ""}
              onChange={(event) =>
                setCollectionGoal(Number(event.target.value.replace(/\D/g, "")))
              }
              placeholder="OFF"
              className="h-14 w-28 shrink-0 rounded-xl border border-white/25 bg-transparent px-4 text-center text-lg font-semibold tabular-nums text-white/90 placeholder:text-white/30 focus:border-hud-amber focus:outline-none"
            />
          </label>
          {collectionGoal > 0 && (
            <div className="flex animate-rise-in items-center justify-between gap-6 motion-reduce:animate-none">
              <span
                data-testid="collection-status"
                className="text-base font-semibold tabular-nums tracking-[0.06em] text-white/70"
              >
                {collectionStatus(collectionCount, collectionGoal)}
              </span>
              <button
                type="button"
                disabled={collectionCount === 0}
                onClick={() => {
                  if (window.confirm(RESTART_COLLECTION_MESSAGE)) {
                    restartCollection();
                  }
                }}
                className="min-h-12 shrink-0 rounded-lg border border-white/25 px-4 text-sm font-semibold tracking-[0.06em] text-white/90 disabled:opacity-30"
              >
                RESTART
              </button>
            </div>
          )}
        </div>
      ),
    },
    {
      key: "viewMode",
      row: (
        <div className="flex min-h-16 flex-col gap-3 py-4">
          <span className="flex flex-col gap-1">
            <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
              HUD mode
            </span>
            <span className="text-sm font-medium text-white/45">
              Sets what the glass does with a detection.
            </span>
          </span>
          <div className="flex gap-2">
            {VIEW_MODE_OPTIONS.map(({ mode, label }) => (
              <button
                key={mode}
                type="button"
                onClick={() => {
                  if (mode !== viewMode) {
                    track("view_mode", { mode });
                    setViewMode(mode);
                  }
                }}
                className={`h-14 flex-1 rounded-xl text-base font-semibold tracking-[0.12em] transition-colors ${
                  viewMode === mode
                    ? "bg-hud-amber text-surface"
                    : "bg-white/10 text-white/70"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      ),
    },
    {
      key: "throttleInference",
      row: (
        <ToggleRow
          label="Throttle inference"
          description="Paces detection to limit heat and battery."
          on={throttleInference}
          onToggle={toggleThrottleInference}
        />
      ),
    },
    {
      key: "sceneChangeGate",
      row: (
        <ToggleRow
          label="Skip still frames"
          description="Pauses inference while the view holds steady."
          on={sceneChangeGate}
          onToggle={toggleSceneChangeGate}
        />
      ),
    },
    {
      key: "sweepScan",
      row: (
        <ToggleRow
          label="Sweep"
          description="Steps each scan across the frame to read its sides."
          on={sweepScan}
          onToggle={toggleSweepScan}
        />
      ),
    },
    {
      key: "secondLook",
      row: (
        <ToggleRow
          label="Second look"
          description="Rescans every sighting up close at full detail."
          on={secondLook}
          onToggle={toggleSecondLook}
        />
      ),
    },
    {
      key: "fourKStream",
      row: (
        <ToggleRow
          label="4K stream"
          description="Asks the camera for 3840x2160 frames."
          on={fourKStream}
          onToggle={toggleFourKStream}
        />
      ),
    },
    {
      key: "confidenceThreshold",
      row: (
        <SliderRow
          label="Min confidence"
          description="Sets the bar for what counts as a detection."
          value={confidenceThreshold}
          defaultValue={DEVELOPER_OPTIONS_OFF.confidenceThreshold}
          min={0.1}
          max={0.9}
          step={0.05}
          format={(level) => level.toFixed(2)}
          onChange={setConfidenceThreshold}
        />
      ),
    },
    {
      key: "sceneFov",
      row: (
        <SliderRow
          label="Scene FoV"
          description="Calibrates scene distances to the camera lens."
          value={sceneFov}
          defaultValue={DEVELOPER_OPTIONS_OFF.sceneFov}
          min={SCENE_FOV_DEG_MIN}
          max={SCENE_FOV_DEG_MAX}
          step={1}
          format={(deg) => `${deg}°`}
          onChange={setSceneFov}
        />
      ),
    },
    {
      key: "videoFile",
      // The picker for a phone, which has no drag gesture. A dropped clip
      // needs no developer options; the status bar's pill clears either.
      row: (
        <div className="flex min-h-16 items-center justify-between gap-6 py-4">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex flex-1 flex-col gap-1 text-left"
          >
            <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
              Video file
            </span>
            <span className="text-sm font-medium text-white/45">
              Scans a local video instead of the camera.
            </span>
          </button>
          <span className="flex items-center gap-4">
            <span
              data-testid="video-file-value"
              className="max-w-40 truncate text-sm font-medium text-white/70"
            >
              {source ? source.name : "Camera"}
            </span>
            {source && (
              <button
                type="button"
                onClick={clearVideoFile}
                className="min-h-12 shrink-0 rounded-lg border border-white/25 px-4 text-sm font-semibold tracking-[0.06em] text-white/90"
              >
                CLEAR
              </button>
            )}
          </span>
          <input
            ref={fileInputRef}
            data-testid="video-file-input"
            type="file"
            accept="video/*"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) {
                setVideoFile(file);
              }
              // Clear the input so picking the same file twice still fires
              // change.
              event.target.value = "";
            }}
          />
        </div>
      ),
    },
    {
      key: "remoteScan",
      row: (
        <button
          type="button"
          data-testid="open-remote-screen"
          onClick={onOpenRemote}
          className="flex min-h-16 items-center justify-between gap-6 py-4 text-left"
        >
          <span className="flex flex-col gap-1">
            <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
              Remote scanning
            </span>
            <span className="text-sm font-medium text-white/45">
              Scans on a paired computer in place of this phone.
            </span>
          </span>
          <ChevronRight
            className="h-5 w-5 shrink-0 text-white/60"
            strokeWidth={2}
          />
        </button>
      ),
    },
    {
      key: "reset",
      // Only the button fires, never the whole row: every other row here is a
      // full-width tap target, and this one deletes the install.
      row: (
        <div className="flex min-h-16 items-center justify-between gap-6 py-4">
          <span className="flex flex-col gap-1">
            <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
              Reset app data
            </span>
            <span className="text-sm font-medium text-white/45">
              Erases storage and caches, then reloads.
            </span>
          </span>
          <button
            type="button"
            onClick={handleReset}
            className="min-h-12 shrink-0 rounded-lg border border-white/25 px-4 text-sm font-semibold tracking-[0.06em] text-white/90"
          >
            RESET
          </button>
        </div>
      ),
    },
  ];

  // Sorted into the groups the screen lists them under. A row no group names
  // is kept, under its own heading, since a hidden row has no other way back.
  const grouped = new Set(DEVELOPER_GROUPS.flatMap(({ keys }) => keys));
  const sections = [
    ...DEVELOPER_GROUPS.map(({ title, keys }) => ({
      title,
      entries: keys.flatMap((key) => rows.filter((row) => row.key === key)),
    })),
    {
      title: UNGROUPED_TITLE,
      entries: rows.filter(({ key }) => !grouped.has(key)),
    },
  ].filter(({ entries }) => entries.length > 0);
  // Each section's place in the whole list, so the entrance stagger runs down
  // the screen rather than restarting under every heading.
  const groups = sections.map((section, index) => ({
    ...section,
    first: sections
      .slice(0, index)
      .reduce((count, { entries }) => count + entries.length, 0),
  }));

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-surface">
      <div className="flex animate-rise-in items-center gap-6 px-6 pb-4 pt-[max(1.5rem,env(safe-area-inset-top))] motion-reduce:animate-none">
        <button
          type="button"
          data-testid="developer-back"
          onClick={onClose}
          className="flex min-h-14 items-center gap-1 rounded-xl border border-white/25 pl-4 pr-6 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
        >
          <ChevronLeft className="h-5 w-5 shrink-0" strokeWidth={2} />
          BACK
        </button>
        <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
          Developer options
        </span>
      </div>

      <div className="flex-1 overflow-y-auto px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto flex w-full max-w-2xl flex-col divide-y divide-white/10">
          <ToggleRow
            label="Enable developer options"
            on={developerOptions}
            onToggle={toggleDeveloperOptions}
          />
        </div>

        {developerOptions &&
          groups.map(({ title, entries, first }) => (
            <section
              key={title}
              className="mx-auto flex w-full max-w-2xl flex-col"
            >
              <h2
                style={{
                  animationDelay: `${(first + 1) * ROW_ENTER_STAGGER_MS}ms`,
                }}
                className="animate-rise-in pb-1 pt-8 text-sm font-semibold tracking-[0.24em] text-hud-amber/80 motion-reduce:animate-none"
              >
                {title}
              </h2>
              <div className="flex flex-col divide-y divide-white/10 border-t border-white/10">
                {entries.map(({ key, row }, index) => (
                  <div
                    key={key}
                    style={{
                      animationDelay: `${(first + index + 1) * ROW_ENTER_STAGGER_MS}ms`,
                    }}
                    className="flex animate-rise-in flex-col motion-reduce:animate-none"
                  >
                    {row}
                  </div>
                ))}
              </div>
            </section>
          ))}
      </div>
    </div>
  );
};
