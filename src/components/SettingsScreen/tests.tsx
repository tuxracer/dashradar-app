import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsButton } from "@/components/SettingsButton";
import { SettingsScreen } from "@/components/SettingsScreen";
import {
  SettingsProvider,
  STORAGE_KEY,
  useSettings,
} from "@/context/SettingsContext";
import type { PersistedSettings } from "@/context/SettingsContext";
import { VideoSourceProvider } from "@/context/VideoSourceContext";
import { DEFAULT_MODEL } from "@/lib/detectionModels";

/**
 * The model screen reads the running model from DetectionContext and the video
 * source provider detaches the engine's video on a swap; neither needs a worker
 * here.
 */
const detachVideo = vi.fn();
vi.mock("@/context/DetectionContext", () => ({
  useDetection: () => ({ activeModel: DEFAULT_MODEL, detachVideo }),
}));

beforeEach(() => {
  // jsdom implements neither, and a picked clip is played from an object URL.
  URL.createObjectURL = vi.fn(() => "blob:mock/clip");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  window.localStorage.clear();
});

/** The settings field currently persisted to localStorage. */
const stored = <K extends keyof PersistedSettings>(key: K) =>
  JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}")[key];

/** Renders the settings panel under the providers it consumes. */
const renderScreen = () =>
  render(
    <SettingsProvider>
      <VideoSourceProvider>
        <SettingsButton />
        <SettingsScreen />
      </VideoSourceProvider>
    </SettingsProvider>,
  );

const open = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: /open settings/i }));
};

/** Opens the settings panel. */
const renderOpenSettings = async () => {
  const user = userEvent.setup();
  renderScreen();
  await open(user);
  return user;
};

/**
 * Walks to the model picker the way someone does now: the developer screen,
 * its master switch, then the Detection model row it reveals.
 */
const openPicker = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByTestId("open-developer-screen"));
  await user.click(screen.getByText("Enable developer options"));
  await user.click(screen.getByTestId("open-model-screen"));
};

/**
 * Every toggle row the panel itself owns, the settings field it writes, and the
 * value one tap leaves behind. A row wired to the wrong field is silent in the
 * UI, so this is the guard that each one reaches its own setting.
 */
const TOGGLE_ROWS: ReadonlyArray<{
  label: string;
  key: keyof PersistedSettings;
  afterTap: boolean;
}> = [
  { label: "Audio alerts", key: "radarAudio", afterTap: false },
  { label: "Detection image", key: "detectionImage", afterTap: true },
];

describe("SettingsScreen", () => {
  it("renders nothing until the panel is opened", async () => {
    const user = userEvent.setup();
    renderScreen();
    expect(screen.queryByText("Audio alerts")).not.toBeInTheDocument();
    await open(user);
    expect(screen.getByText("Audio alerts")).toBeInTheDocument();
  });

  it.each(TOGGLE_ROWS)(
    "writes $key when the $label row is tapped",
    async ({ label, key, afterTap }) => {
      const user = await renderOpenSettings();
      await user.click(screen.getByText(label));
      expect(stored(key)).toBe(afterTap);
    },
  );

  // The developer rows moved behind their own screen. The panel must not carry
  // any of them, whatever the master switch says, or the split it was given
  // would only be half done.
  it("keeps every developer row off the panel", async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ developerOptions: true }),
    );
    await renderOpenSettings();
    for (const label of [
      "Debug overlay",
      "Round-trip",
      "Camera preview",
      "Detection view",
      "Throttle inference",
      "Min confidence",
      "Scene FoV",
      "Video file",
      "Reset app data",
    ]) {
      expect(screen.queryByText(label)).not.toBeInTheDocument();
    }
    // The driver-facing rows are what is left.
    expect(screen.getByText("Audio alerts")).toBeInTheDocument();
    expect(screen.getByText("Detection image")).toBeInTheDocument();
    expect(screen.getByTestId("open-developer-screen")).toBeInTheDocument();
    // The picker moved behind the developer screen with the rest of them.
    expect(screen.queryByTestId("open-model-screen")).toBeNull();
    expect(screen.queryByText("Detection model")).not.toBeInTheDocument();
  });

  it("closes on the close button", async () => {
    const user = await renderOpenSettings();
    await user.click(screen.getByRole("button", { name: /close settings/i }));
    expect(screen.queryByText("Audio alerts")).not.toBeInTheDocument();
  });

  it("closes on Escape", async () => {
    const user = await renderOpenSettings();
    await user.keyboard("{Escape}");
    expect(screen.queryByText("Audio alerts")).not.toBeInTheDocument();
  });

  // Escape used to close the panel outright from the model screen. This
  // component is rendered unconditionally and only returns null, so it never
  // unmounts: the sub-screen state survived, and reopening settings landed on
  // the picker instead of the panel. The picker is now two screens deep, so
  // one press has to land on the screen that opened it.
  it("backs out of the model screen on Escape, one screen at a time", async () => {
    const user = await renderOpenSettings();
    await openPicker(user);
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("model-back")).toBeNull();
    expect(screen.getByTestId("developer-back")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.getByText("Audio alerts")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByText("Audio alerts")).not.toBeInTheDocument();
  });

  // The developer screen is on the same stack as the picker and gets the same
  // treatment; the two share one piece of state, so a regression in either
  // shows up here.
  it("backs out of the developer screen on Escape before closing the panel", async () => {
    const user = await renderOpenSettings();
    await user.click(screen.getByTestId("open-developer-screen"));
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("developer-back")).toBeNull();
    expect(screen.getByText("Audio alerts")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByText("Audio alerts")).not.toBeInTheDocument();
  });

  // The card is a third screen on the same stack, and the panel's Escape
  // handler cannot see it, so one press has to stop at the picker rather than
  // taking both down.
  it("backs out of a model card on Escape before the picker", async () => {
    const user = await renderOpenSettings();
    await openPicker(user);
    await user.click(screen.getByTestId(`model-option-${DEFAULT_MODEL.id}`));
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("model-card-use")).toBeNull();
    expect(screen.getByTestId("model-back")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("model-back")).toBeNull();
    expect(screen.getByTestId("developer-back")).toBeInTheDocument();
  });

  it("returns to the developer screen from the picker", async () => {
    const user = await renderOpenSettings();
    await openPicker(user);
    expect(screen.getByTestId("model-back")).toBeInTheDocument();
    await user.click(screen.getByTestId("model-back"));
    expect(screen.getByText("Enable developer options")).toBeInTheDocument();
  });

  it("offers the upload log on the panel only with developer options on", async () => {
    const user = await renderOpenSettings();
    expect(screen.queryByTestId("open-upload-log")).toBeNull();
    await user.click(screen.getByTestId("open-developer-screen"));
    await user.click(screen.getByText("Enable developer options"));
    await user.click(screen.getByTestId("developer-back"));
    await user.click(screen.getByTestId("open-upload-log"));
    await user.click(await screen.findByTestId("upload-log-back"));
    expect(screen.getByTestId("open-developer-screen")).toBeInTheDocument();
  });

  // The developer screen is where the master switch lives, so the row that
  // opens it cannot be behind that switch.
  it("opens the developer screen with developer options off", async () => {
    const user = await renderOpenSettings();
    await user.click(screen.getByTestId("open-developer-screen"));
    expect(screen.getByTestId("developer-back")).toBeInTheDocument();
    expect(screen.getByText("Enable developer options")).toBeInTheDocument();
  });

  // The length is a choice about a recording, so it must not be offered, or
  // written, while there is none.
  it("shows the video length only while recording is on", async () => {
    const user = await renderOpenSettings();
    await user.click(screen.getByTestId("open-recording-screen"));
    expect(screen.queryByText("Video length")).not.toBeInTheDocument();
    await user.click(screen.getByText("Record video"));
    expect(stored("recording")).toBe(true);
    await user.click(screen.getByRole("button", { name: "10 MIN" }));
    expect(stored("recordingMinutes")).toBe(10);
    await user.click(screen.getByRole("button", { name: "3" }));
    expect(stored("recordingMaxVideos")).toBe(3);
    await user.click(screen.getByText("Record video"));
    expect(screen.queryByText("Video length")).not.toBeInTheDocument();
  });

  it("reads the recording state back on the panel's row", async () => {
    const user = await renderOpenSettings();
    expect(screen.getByTestId("recording-readout")).toHaveTextContent("OFF");
    await user.click(screen.getByTestId("open-recording-screen"));
    await user.click(screen.getByText("Record video"));
    await user.click(screen.getByRole("button", { name: "3 MIN" }));
    await user.click(screen.getByTestId("recording-back"));
    expect(screen.getByTestId("recording-readout")).toHaveTextContent("3 MIN");
  });

  it("backs out of the recording screen on Escape before closing the panel", async () => {
    const user = await renderOpenSettings();
    await user.click(screen.getByTestId("open-recording-screen"));
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("recording-back")).toBeNull();
    expect(screen.getByText("Audio alerts")).toBeInTheDocument();
  });

  // The REC pill opens the recording screen with no panel under it, so
  // backing out has to land on the road view, not on a settings list the
  // driver never asked for.
  it("closes settings when backing out of a recording screen opened directly", async () => {
    const user = userEvent.setup();
    const OpenRecording = () => {
      const { openRecording } = useSettings();
      return (
        <button type="button" onClick={openRecording}>
          pill
        </button>
      );
    };
    render(
      <SettingsProvider>
        <OpenRecording />
        <SettingsScreen />
      </SettingsProvider>,
    );
    await user.click(screen.getByText("pill"));
    expect(screen.getByText("Record video")).toBeInTheDocument();
    await user.click(screen.getByTestId("recording-back"));
    expect(screen.queryByText("Record video")).not.toBeInTheDocument();
    expect(screen.queryByText("Audio alerts")).not.toBeInTheDocument();
    // And the plain way in still lands on the panel afterwards.
    await user.click(screen.getByText("pill"));
    await user.keyboard("{Escape}");
    expect(screen.queryByText("Record video")).not.toBeInTheDocument();
  });

  it("returns to the panel from the developer screen", async () => {
    const user = await renderOpenSettings();
    await user.click(screen.getByTestId("open-developer-screen"));
    await user.click(screen.getByTestId("developer-back"));
    expect(screen.getByText("Audio alerts")).toBeInTheDocument();
    expect(screen.queryByTestId("developer-back")).toBeNull();
  });
});
