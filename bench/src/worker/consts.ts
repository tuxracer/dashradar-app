/** CacheStorage bucket the weights are kept in between visits. */
export const BENCH_MODEL_CACHE = "bench-model-cache";

/** Minimum gap between download progress messages. */
export const PROGRESS_INTERVAL_MS = 250;

/** Bytes in one megabyte, for progress text. */
export const BYTES_PER_MB = 1_000_000;

/** Raw profile events kept verbatim in the results. */
export const PROFILE_SAMPLE_EVENTS = 3;

/** Adapter limits worth recording: the ones compute shaders run into. */
export const RECORDED_LIMITS = [
  "maxComputeInvocationsPerWorkgroup",
  "maxComputeWorkgroupSizeX",
  "maxComputeWorkgroupSizeY",
  "maxComputeWorkgroupSizeZ",
  "maxComputeWorkgroupStorageSize",
  "maxComputeWorkgroupsPerDimension",
  "maxStorageBuffersPerShaderStage",
  "maxStorageBufferBindingSize",
  "maxUniformBufferBindingSize",
  "maxBufferSize",
  "maxBindGroups",
  "maxBindingsPerBindGroup",
  "maxTextureDimension2D",
  "minStorageBufferOffsetAlignment",
] as const;

/** Logit the test-only perturbation forces onto one query, far above threshold. */
export const PERTURB_LOGIT = 4;
