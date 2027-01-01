import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SampleUploadProvider } from "@/context/SampleUploadContext";
import {
  SettingsProvider,
  STORAGE_KEY,
  useSettings,
} from "@/context/SettingsContext";
import type {
  Rating,
  RoboflowUploader,
  UploadSnapshot,
} from "@/lib/roboflowUpload";

/** An uploader whose only behavior is publishing frames as having landed. */
const fakeUploader = () => {
  let snapshot: UploadSnapshot = {
    awaitingVerdict: 0,
    queued: 0,
    uploaded: 0,
    landed: { correct: 0, wrong: 0, unrated: 0, drawn: 0 },
    collected: 0,
  };
  const listeners = new Set<() => void>();
  const uploader: RoboflowUploader = {
    getSnapshot: () => snapshot,
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    setTarget: () => {},
    setAsking: () => {},
    accept: () => false,
    resolve: () => {},
    discard: () => {},
    flush: () => {},
    rate: async () => "rated",
    annotate: async () => "rated",
    remove: async () => undefined,
    readOriginal: async () => undefined,
    readProject: async () => ({ images: [] }),
    readProjectImage: async () => undefined,
    findLogged: async () => undefined,
    labelProjectImage: async () => "rated",
    removeProjectImage: async () => undefined,
    removeProjectImages: async () => ({ removed: [] }),
    countMissing: async () => 0,
    copyLog: async () => ({ copied: 0, skipped: 0, of: 0 }),
    readLog: async () => ({ entries: [], total: 0 }),
    addPicture: async () => "rated",
  };
  const land = (rating: Rating, collected = 0) => {
    act(() => {
      snapshot = {
        ...snapshot,
        uploaded: snapshot.uploaded + 1,
        landed: { ...snapshot.landed, [rating]: snapshot.landed[rating] + 1 },
        collected: snapshot.collected + collected,
      };
      for (const listener of [...listeners]) {
        listener();
      }
    });
  };
  return { uploader, land };
};

const Count = () => {
  const { collectionCount, setCollectionGoal } = useSettings();
  return (
    <button type="button" onClick={() => setCollectionGoal(0)}>
      {collectionCount}
    </button>
  );
};

/** Mounts the provider over stored settings and a fake uploader. */
const mount = (settings: object) => {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  const { uploader, land } = fakeUploader();
  render(
    <SettingsProvider>
      <SampleUploadProvider createUploader={() => uploader}>
        <Count />
      </SampleUploadProvider>
    </SettingsProvider>,
  );
  const stored = (): unknown =>
    JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}")
      .collectionCount;
  return { land, stored };
};

afterEach(() => {
  window.localStorage.clear();
});

describe("collection goal", () => {
  it("counts each frame the uploader reports as collected", () => {
    const { land, stored } = mount({
      developerOptions: true,
      collectionGoal: 200,
      collectionCount: 5,
    });
    land("correct", 1);
    land("correct", 1);
    expect(screen.getByRole("button").textContent).toBe("7");
    expect(stored()).toBe(7);
  });

  it("does not count a frame that lands without adding to the collection", () => {
    const { land, stored } = mount({
      developerOptions: true,
      collectionGoal: 200,
    });
    land("wrong");
    land("drawn");
    land("unrated");
    expect(stored()).toBe(0);
    // The next collected one is still counted once, not with those before it.
    land("drawn", 1);
    expect(stored()).toBe(1);
  });

  it("counts nothing with no goal set", () => {
    const { land, stored } = mount({
      developerOptions: true,
      collectionGoal: 0,
      collectionCount: 5,
    });
    land("correct", 1);
    expect(stored()).toBe(5);
  });

  it("does not count frames that landed while the goal was off", () => {
    const { land, stored } = mount({
      developerOptions: true,
      collectionGoal: 200,
    });
    land("correct", 1);
    act(() => screen.getByRole("button").click());
    land("correct", 1);
    expect(stored()).toBe(1);
  });
});
