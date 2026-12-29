import type { ConnectionPath, RemoteScanStages } from "@/lib/remoteLink";
import { BYTES_PER_KB, FRAME_FORMAT_NAME, ROUTE_NAME } from "./consts";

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
  readProbe,
  encodeMs,
  requestMs,
  host,
  model,
  finishMs,
}: RemoteScanStages): { label: string; ms: number }[] => [
  { label: "Cut and check the square", ms: readMs },
  ...(
    [
      ["· tried: draw from the camera", readProbe?.cameraDrawMs],
      [
        `· tried: copy the camera frame (${readProbe?.cameraFormat ?? "?"})`,
        readProbe?.cameraCopyMs,
      ],
      ["· tried: copy the captured bitmap", readProbe?.bitmapCopyMs],
    ] as const
  ).flatMap(([label, ms]) => (ms === undefined ? [] : [{ label, ms }])),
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
}: {
  stages: RemoteScanStages;
  /** The capture before the frame was sent, where the caller knows it. */
  captureMs?: number;
}) => (
  <>
    <Detail
      label="Frame sent"
      value={`${FRAME_FORMAT_NAME[stages.format]}, ${Math.round(stages.bytes / BYTES_PER_KB)} kB`}
    />
    {captureMs !== undefined && (
      <Detail label="Capture" value={`${Math.round(captureMs)} ms`} />
    )}
    {stageRows(stages).map(({ label, ms }) => (
      <Detail key={label} label={label} value={`${Math.round(ms)} ms`} />
    ))}
  </>
);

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
