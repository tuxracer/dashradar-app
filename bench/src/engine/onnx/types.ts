/** ONNX TensorProto.DataType values this engine reads. */
export const ONNX_FLOAT = 1;
export const ONNX_INT32 = 6;
export const ONNX_INT64 = 7;
export const ONNX_BOOL = 9;
export const ONNX_FLOAT16 = 10;
export const ONNX_DOUBLE = 11;

/** A tensor's bytes as stored in the file: a view, never a copy. */
export type OnnxTensor = {
  name: string;
  dims: number[];
  dataType: number;
  /** `raw_data`, little-endian, or empty when the typed fields were used. */
  raw: Uint8Array;
  /** `float_data`, `int32_data` or `int64_data`, for tensors stored that way. */
  values: number[];
};

export type OnnxAttribute =
  | { kind: "int"; value: number }
  | { kind: "float"; value: number }
  | { kind: "string"; value: string }
  | { kind: "ints"; value: number[] }
  | { kind: "floats"; value: number[] }
  | { kind: "tensor"; value: OnnxTensor };

export type OnnxNode = {
  name: string;
  opType: string;
  domain: string;
  inputs: string[];
  outputs: string[];
  attributes: Record<string, OnnxAttribute>;
};

export type OnnxValueInfo = {
  name: string;
  elemType: number;
  /** -1 for a dimension the file leaves symbolic. */
  shape: number[];
};

export type OnnxModel = {
  opset: number;
  nodes: OnnxNode[];
  initializers: Map<string, OnnxTensor>;
  inputs: OnnxValueInfo[];
  outputs: OnnxValueInfo[];
};
