import { afterEach, describe, expect, it } from "vitest";
import { CONFIDENCE_THRESHOLD } from "@/lib/detection";
import {
  SCENE_FOV_DEG_DEFAULT,
  SCENE_FOV_DEG_MAX,
  SCENE_FOV_DEG_MIN,
} from "@/lib/scenePlacement";
import {
  createSettingsStore,
  RECORDING_MAX_VIDEOS_OPTIONS,
  RECORDING_MINUTES_DEFAULT,
  RECORDING_MINUTES_OPTIONS,
  SETTINGS_VERSION,
  SETTINGS_VERSION_SWEEP_ON,
  snapRecordingMaxVideos,
  snapRecordingMinutes,
  snapSceneFov,
  STORAGE_KEY,
} from "@/lib/settingsStore";

afterEach(() => {
  window.localStorage.clear();
});

/** Seeds localStorage with `blob`, if any, and builds a fresh store over it. */
const mountStore = (blob?: object) => {
  if (blob) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(blob));
  return createSettingsStore();
};

describe("snapSceneFov", () => {
  it("resolves a non-finite value to the default lens", () => {
    expect(snapSceneFov(NaN)).toBe(SCENE_FOV_DEG_DEFAULT);
    expect(snapSceneFov(Infinity)).toBe(SCENE_FOV_DEG_DEFAULT);
    expect(snapSceneFov(-Infinity)).toBe(SCENE_FOV_DEG_DEFAULT);
  });

  it("rounds to a whole degree", () => {
    expect(snapSceneFov(67.4)).toBe(67);
    expect(snapSceneFov(67.6)).toBe(68);
  });

  it("clamps an out-of-range value to the nearest end", () => {
    expect(snapSceneFov(200)).toBe(SCENE_FOV_DEG_MAX);
    expect(snapSceneFov(10)).toBe(SCENE_FOV_DEG_MIN);
  });

  it("snaps the value handed to setSceneFov", () => {
    const store = mountStore({ developerOptions: true });
    store.setSceneFov(72.6);
    expect(store.getSnapshot().sceneFov).toBe(73);
  });
});

describe("scene FoV gating", () => {
  it("reports the default lens while developer options are off", () => {
    const store = mountStore({ developerOptions: false, sceneFov: 80 });
    expect(store.getSnapshot().sceneFov).toBe(SCENE_FOV_DEG_DEFAULT);
  });

  it("reports the stored lens once developer options are on", () => {
    const store = mountStore({ developerOptions: true, sceneFov: 80 });
    expect(store.getSnapshot().sceneFov).toBe(80);
  });
});

describe("confidence threshold across a changed default", () => {
  const chosen = CONFIDENCE_THRESHOLD - 0.2;

  it("keeps a chosen threshold while the default is the one it was chosen under", () => {
    const store = mountStore({
      developerOptions: true,
      confidenceThreshold: chosen,
      confidenceDefault: CONFIDENCE_THRESHOLD,
    });
    expect(store.getSnapshot().confidenceThreshold).toBeCloseTo(chosen);
  });

  it("drops a threshold chosen under a different default", () => {
    const store = mountStore({
      developerOptions: true,
      confidenceThreshold: chosen,
      confidenceDefault: CONFIDENCE_THRESHOLD - 0.05,
    });
    expect(store.getSnapshot().confidenceThreshold).toBe(CONFIDENCE_THRESHOLD);
  });

  it("drops a threshold stored before the default was recorded", () => {
    const store = mountStore({
      developerOptions: true,
      confidenceThreshold: chosen,
    });
    expect(store.getSnapshot().confidenceThreshold).toBe(CONFIDENCE_THRESHOLD);
  });

  it("holds a threshold chosen after the reset across the next launch", () => {
    mountStore({ developerOptions: true }).setConfidenceThreshold(chosen);
    expect(createSettingsStore().getSnapshot().confidenceThreshold).toBeCloseTo(
      chosen,
    );
  });
});

describe("view mode", () => {
  it("persists a scene selection and reloads into it", () => {
    const first = mountStore({ developerOptions: true });
    expect(first.getSnapshot().viewMode).toBe("radar");
    first.setViewMode("scene");
    expect(first.getSnapshot().viewMode).toBe("scene");

    const second = createSettingsStore();
    expect(second.getSnapshot().viewMode).toBe("scene");
  });

  it("shows the radar view while developer options are off", () => {
    const store = mountStore({ developerOptions: false, viewMode: "scene" });
    expect(store.getSnapshot().viewMode).toBe("radar");
  });

  it("carries a stored voting view mode over as the voting switch", () => {
    const store = mountStore({
      developerOptions: true,
      viewMode: "voting",
      roboflowApiKey: "kept",
    });
    const snapshot = store.getSnapshot();
    expect(snapshot.voting).toBe(true);
    expect(snapshot.viewMode).toBe("radar");
    expect(snapshot.roboflowApiKey).toBe("kept");
  });

  it("carries a stored detection or model view switch over as the view mode", () => {
    expect(
      mountStore({ developerOptions: true, detectionView: true }).getSnapshot()
        .viewMode,
    ).toBe("detection");
    expect(
      mountStore({
        developerOptions: true,
        detectionView: true,
        modelView: true,
      }).getSnapshot().viewMode,
    ).toBe("model");
  });

  it("falls back to defaults when a stored viewMode is invalid", () => {
    const store = mountStore({ viewMode: "hologram", radarAudio: false });
    expect(store.getSnapshot().viewMode).toBe("radar");
    // The guard rejects the whole blob, so every field is back at default.
    expect(store.getSnapshot().radarAudio).toBe(true);
  });

  it("defaults a blob predating both fields without rejecting it", () => {
    const store = mountStore({
      settingsVersion: SETTINGS_VERSION,
      developerOptions: true,
      radarAudio: false,
    });
    expect(store.getSnapshot().viewMode).toBe("radar");
    expect(store.getSnapshot().sceneFov).toBe(SCENE_FOV_DEG_DEFAULT);
    expect(store.getSnapshot().radarAudio).toBe(false);
  });
});

describe("validating a stored blob", () => {
  it("rejects a blob whose field is the wrong type", () => {
    // A value of the wrong shape reaching a consumer is worse than losing the
    // stored tweaks, so a bad field takes the whole blob down to defaults
    // rather than being merged in and read as settings.
    const store = mountStore({
      settingsVersion: SETTINGS_VERSION,
      radarAudio: "yes",
      detectionImage: true,
    });
    expect(store.getSnapshot().radarAudio).toBe(true);
    expect(store.getSnapshot().detectionImage).toBe(false);
  });

  it("rejects a modelIds list holding anything but strings", () => {
    const store = mountStore({
      settingsVersion: SETTINGS_VERSION,
      developerOptions: true,
      modelIds: ["fine", 7],
    });
    expect(store.getSnapshot().developerOptions).toBe(false);
  });

  it("keeps a blob carrying a key this build does not know", () => {
    // A blob written by a newer build, or by one that has since dropped a
    // setting, still has to load: the fields both builds share are good.
    const store = mountStore({
      settingsVersion: SETTINGS_VERSION,
      radarAudio: false,
      settingFromTheFuture: { nested: true },
    });
    expect(store.getSnapshot().radarAudio).toBe(false);
  });
});

describe("sweep", () => {
  it("is on for a driver who never opened developer options", () => {
    expect(mountStore().getSnapshot().sweepScan).toBe(true);
    expect(
      mountStore({ developerOptions: false }).getSnapshot().sweepScan,
    ).toBe(true);
  });

  it("turns on for an install that stored it off before it became the default", () => {
    const store = mountStore({
      settingsVersion: SETTINGS_VERSION_SWEEP_ON - 1,
      developerOptions: true,
      sweepScan: false,
    });
    expect(store.getSnapshot().sweepScan).toBe(true);
  });

  it("stays off for someone who switched it off since", () => {
    const store = mountStore({
      settingsVersion: SETTINGS_VERSION,
      developerOptions: true,
      sweepScan: false,
    });
    expect(store.getSnapshot().sweepScan).toBe(false);
  });

  it("leaves the choices an earlier migration already settled", () => {
    const store = mountStore({
      settingsVersion: SETTINGS_VERSION - 1,
      developerOptions: true,
      showDebug: true,
    });
    expect(store.getSnapshot().showDebug).toBe(true);
  });
});

describe("snapRecordingMinutes", () => {
  it("resolves a non-finite value to the default", () => {
    expect(snapRecordingMinutes(NaN)).toBe(RECORDING_MINUTES_DEFAULT);
    expect(snapRecordingMinutes(Infinity)).toBe(RECORDING_MINUTES_DEFAULT);
  });

  it("snaps a length that is not offered to the nearest one that is", () => {
    for (const minutes of [-4, 0, 2.4, 7, 600]) {
      expect(RECORDING_MINUTES_OPTIONS).toContain(
        snapRecordingMinutes(minutes),
      );
    }
    expect(snapRecordingMinutes(600)).toBe(
      Math.max(...RECORDING_MINUTES_OPTIONS),
    );
    expect(snapRecordingMinutes(-4)).toBe(
      Math.min(...RECORDING_MINUTES_OPTIONS),
    );
  });

  // A hand-edited or corrupt blob must not reach the recorder as a length
  // nobody could have picked.
  it("snaps a stored length on load", () => {
    const store = mountStore({ recording: true, recordingMinutes: 9_000 });
    expect(RECORDING_MINUTES_OPTIONS).toContain(
      store.getSnapshot().recordingMinutes,
    );
  });
});

describe("snapRecordingMaxVideos", () => {
  // Nothing else bounds how much video is kept, so a corrupt blob must not
  // reach the recorder as a number nobody could have picked.
  it("snaps a stored number of videos on load", () => {
    for (const recordingMaxVideos of [9_000, 0, -3]) {
      const store = mountStore({ recording: true, recordingMaxVideos });
      expect(RECORDING_MAX_VIDEOS_OPTIONS).toContain(
        store.getSnapshot().recordingMaxVideos,
      );
    }
    expect(RECORDING_MAX_VIDEOS_OPTIONS).toContain(snapRecordingMaxVideos(NaN));
  });
});

describe("collection goal", () => {
  it("counts up under a goal and starts over on a restart", () => {
    const store = mountStore({ developerOptions: true });
    store.setCollectionGoal(200);
    store.addCollected(2);
    store.addCollected(1);
    expect(store.getSnapshot().collectionCount).toBe(3);
    // Survives a relaunch: a goal is collected over several drives.
    expect(createSettingsStore().getSnapshot().collectionCount).toBe(3);
    store.restartCollection();
    expect(store.getSnapshot().collectionCount).toBe(0);
    expect(store.getSnapshot().collectionGoal).toBe(200);
  });

  it("keeps the count when the goal is changed or cleared", () => {
    const store = mountStore({ developerOptions: true });
    store.setCollectionGoal(200);
    store.addCollected(40);
    store.setCollectionGoal(0);
    store.setCollectionGoal(250);
    expect(store.getSnapshot().collectionCount).toBe(40);
  });

  it("reports no goal while developer options are off", () => {
    const store = mountStore({
      developerOptions: false,
      collectionGoal: 200,
      collectionCount: 40,
    });
    expect(store.getSnapshot().collectionGoal).toBe(0);
    expect(store.getSnapshot().collectionCount).toBe(0);
  });

  // NaN is stored as null, which fails validation and resets every setting.
  it("never stores a goal that is not a number", () => {
    const store = mountStore({ developerOptions: true, radarAudio: false });
    store.setCollectionGoal(NaN);
    expect(store.getSnapshot().collectionGoal).toBe(0);
    expect(createSettingsStore().getSnapshot().radarAudio).toBe(false);
  });

  it("snaps a goal to a whole number from zero up", () => {
    const store = mountStore({ developerOptions: true });
    store.setCollectionGoal(-5);
    expect(store.getSnapshot().collectionGoal).toBe(0);
    store.setCollectionGoal(12.6);
    expect(store.getSnapshot().collectionGoal).toBe(13);
  });
});
