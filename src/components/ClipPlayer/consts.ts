import { recordingAmount } from "@/lib/driveRecorder";
import type { RecordedSegment } from "@/lib/recordingStore";

/**
 * Asked before one video is deleted. It names the length and size, which is
 * what tells a driver they are about to lose the clip they meant to.
 */
export const clipDeleteConfirm = (clip: RecordedSegment): string =>
  `Delete this video (${recordingAmount(clip.durationMs, clip.bytes)})? This cannot be undone.`;
