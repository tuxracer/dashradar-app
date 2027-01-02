import { answerAgeMs, FRAME_PIECE_BYTES } from "@/lib/remoteLink";
import type {
  ConnectionPath,
  RemoteScanStages,
  VideoStats,
} from "@/lib/remoteLink";
import { BYTES_PER_KB, ROUTE_NAME } from "./consts";

export * from "./consts";

/** One labeled value in a list of connection facts; goes inside a `<dl>`. */
export const Detail = ({ label, value }: { label: string; value: string }) => (
  <div className="flex items-baseline justify-between gap-6 py-2">
    <dt className="text-sm font-medium text-white/45">{label}</dt>
    <dd className="text-right font-mono text-sm text-white/85">{value}</dd>
  </div>
);

/**
 * One answered frame as the rows of its breakdown, in the order the time was
 * spent. The network's row is what the wait for the answer leaves once the
 * computer's own total is taken out, so a host that does not time itself gets
 * one row for both.
 */
const stageRows = ({
  readMs,
  copyMs,
  convertMs,
  encodeMs,
  requestMs,
  host,
  model,
  finishMs,
}: RemoteScanStages): { label: string; ms: number }[] => [
  { label: "Cut and check the square", ms: readMs },
  ...(copyMs !== undefined && convertMs !== undefined
    ? [
        { label: "· copy the camera frame", ms: copyMs },
        { label: "· shrink and convert it", ms: convertMs },
      ]
    : []),
  { label: "Encode", ms: encodeMs },
  ...(host
    ? [
        { label: "Network, both ways", ms: requestMs - host.totalMs },
        { label: "Decode on the computer", ms: host.decodeMs },
        { label: "Model on the computer", ms: model.inferenceMs },
        {
          label: "Other work on the computer",
          ms: host.totalMs - host.decodeMs - model.inferenceMs,
        },
      ]
    : [{ label: "Network and the computer", ms: requestMs }]),
  { label: "Cutout and saved frame", ms: finishMs },
  {
    label: "Total after capture",
    ms: readMs + encodeMs + requestMs + finishMs,
  },
];

/**
 * Where one answered frame's time went, as `Detail` rows. Shared by the phone
 * and the computer so the two cannot describe one frame differently.
 */
export const StageDetails = ({
  stages,
  captureMs,
  roundTripMs,
}: {
  stages: RemoteScanStages;
  /** The capture before the frame was sent, where the caller knows it. */
  captureMs?: number;
  /** The connection's round trip, which a video answer's age is worked out with. */
  roundTripMs?: number;
}) => {
  const pieces = Math.max(1, Math.ceil(stages.bytes / FRAME_PIECE_BYTES));
  // Answered from the video stream: nothing was read, encoded or sent for it.
  if (stages.video) {
    const { requestMs, host, model, finishMs, heldMs } = stages;
    const age = answerAgeMs({ host, heldMs, roundTripMs });
    const rows = [
      { label: "Waited for the computer's next answer", ms: requestMs },
      ...(host
        ? [
            {
              label: "Read the video frame on the computer",
              ms: host.decodeMs,
            },
            { label: "Model on the computer", ms: model.inferenceMs },
            {
              label: "Other work on the computer",
              ms: host.totalMs - host.decodeMs - model.inferenceMs,
            },
          ]
        : []),
      { label: "Cutout and saved frame", ms: finishMs },
    ];
    return (
      <>
        <Detail
          label="Scanned from"
          value={`video, ${stages.video.width}x${stages.video.height}`}
        />
        {stages.build && <Detail label="Phone build" value={stages.build} />}
        {host?.build && <Detail label="Computer build" value={host.build} />}
        {rows.map(({ label, ms }) => (
          <Detail key={label} label={label} value={`${Math.round(ms)} ms`} />
        ))}
        {age !== undefined && (
          <Detail
            label="Age of the answer"
            value={`about ${Math.round(age)} ms, ${
              host?.frameAgeFrom === "capture"
                ? "since the camera saw it"
                : "not counting the phone's encoding"
            }`}
          />
        )}
      </>
    );
  }
  return (
    <>
      <Detail
        label="Frame sent"
        value={`${Math.round(stages.bytes / BYTES_PER_KB)} kB JPEG, ${pieces === 1 ? "1 piece" : `${pieces} pieces`}`}
      />
      {captureMs !== undefined && (
        <Detail label="Capture" value={`${Math.round(captureMs)} ms`} />
      )}
      {stages.build && <Detail label="Phone build" value={stages.build} />}
      {stages.host?.build && (
        <Detail label="Computer build" value={stages.host.build} />
      )}
      {stages.readFrom && <Detail label="Read from" value={stages.readFrom} />}
      {stageRows(stages).map(({ label, ms }) => (
        <Detail key={label} label={label} value={`${Math.round(ms)} ms`} />
      ))}
    </>
  );
};

/** The connection's route and its own round trip, as `Detail` rows. */
export const PathDetails = ({ path }: { path: ConnectionPath | undefined }) => (
  <>
    <Detail
      label="Connection path"
      value={
        path
          ? `${ROUTE_NAME[path.route]} (${[`${path.ours} to ${path.theirs}`, path.protocol, path.network].filter(Boolean).join(", ")})`
          : "not connected"
      }
    />
    <Detail
      label="Connection round trip"
      value={
        path?.roundTripMs === undefined
          ? "not measured"
          : `${Math.round(path.roundTripMs)} ms`
      }
    />
  </>
);

/** What a video stream is carrying, as one `Detail` row. */
export const VideoDetails = ({
  label,
  video,
}: {
  label: string;
  video: VideoStats | undefined;
}) => (
  <Detail
    label={label}
    value={
      video
        ? [
            `${video.width}x${video.height}`,
            video.framesPerSecond === undefined
              ? undefined
              : `${Math.round(video.framesPerSecond)} frames a second`,
            video.megabitsPerSecond === undefined
              ? undefined
              : `${video.megabitsPerSecond.toFixed(1)} Mbit/s`,
            video.limitedBy && `held back by ${video.limitedBy}`,
          ]
            .filter(Boolean)
            .join(", ")
        : "none"
    }
  />
);
