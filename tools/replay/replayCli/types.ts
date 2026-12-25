import type { ArmSummary, ClipScore } from "../scoreDrive";
import type { ArmName, DeviceProfile, TimelineEntry } from "../simulateDrive";

export type ArmChoice = ArmName | "both";

export type ReplayOptions = {
  /** Absent when a fake model stands in. */
  weights: string | undefined;
  labels: string;
  clipsDir: string;
  arms: ArmName[];
  device: DeviceProfile;
  threshold: number;
  out: string;
  fakeModel: string | undefined;
};

export type ArmReport = {
  summary: ArmSummary;
  clips: Array<ClipScore & { timeline: TimelineEntry[] }>;
};

export type ReplayReport = {
  generatedAt: string;
  /** Which display event warning seconds are measured from. */
  headlineEvent: "contact";
  settings: {
    weights: string | undefined;
    fakeModel: string | undefined;
    threshold: number;
    device: DeviceProfile;
  };
  arms: Partial<Record<ArmName, ArmReport>>;
};

export class ReplayUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReplayUsageError";
  }
}

export const isReplayUsageError = (error: unknown): error is ReplayUsageError =>
  error instanceof ReplayUsageError;
