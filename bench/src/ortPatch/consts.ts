/** Program names onnxruntime-web 1.31.1 stamps on its shader modules as `label`. */
export const LAYER_NORM_LABEL = "LayerNorm";
export const SKIP_LAYER_NORM_LABEL = "SkipLayerNorm";
export const GEMM_LABEL = "Gemm";
export const MAT_MUL_LABEL = "MatMul";
export const SOFTMAX_LABEL = "Softmax";

export const DEFAULT_LAYER_NORM_ROWS_PER_GROUP = 64;
export const DEFAULT_SOFTMAX_ROWS_PER_GROUP = 64;

/** WebGPU's guaranteed floor for maxComputeWorkgroupsPerDimension, so always legal. */
export const MAX_WORKGROUPS_PER_DIMENSION = 65_535;

/** Largest workgroup the replacement LayerNorm may use: the floor for maxComputeWorkgroupSizeX. */
export const MAX_ROWS_PER_GROUP = 256;
