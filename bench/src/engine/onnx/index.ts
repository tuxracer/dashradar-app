import type {
  OnnxAttribute,
  OnnxModel,
  OnnxNode,
  OnnxTensor,
  OnnxValueInfo,
} from "./types";
import {
  ONNX_BOOL,
  ONNX_DOUBLE,
  ONNX_FLOAT,
  ONNX_FLOAT16,
  ONNX_INT32,
  ONNX_INT64,
} from "./types";

export * from "./types";

const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_LENGTH = 2;
const WIRE_FIXED32 = 5;

/** Int64 values are clamped here: shapes and indices fit, and ONNX uses the extremes only as "to the end". */
const INT_LIMIT = 2 ** 31 - 1;

type Field =
  | { wire: typeof WIRE_VARINT; value: number }
  | { wire: typeof WIRE_FIXED32 | typeof WIRE_FIXED64; at: number }
  | { wire: typeof WIRE_LENGTH; start: number; end: number };

type Reader = { readonly bytes: Uint8Array; readonly view: DataView };

const decoder = new TextDecoder();

const clampInt = (value: bigint): number =>
  Number(
    value > BigInt(INT_LIMIT)
      ? BigInt(INT_LIMIT)
      : value < BigInt(-INT_LIMIT - 1)
        ? BigInt(-INT_LIMIT - 1)
        : value,
  );

/**
 * Read a varint as a signed 64-bit value. Short ones take the number path; a
 * negative int64 is ten bytes long and goes through BigInt to keep its sign.
 */
const readVarint = (
  bytes: Uint8Array,
  pos: number,
  end: number,
): [value: number, next: number] => {
  let value = 0;
  let scale = 1;
  for (let at = pos; at < end; at += 1) {
    const byte = bytes[at];
    if (at - pos === 6) {
      let wide = BigInt(value);
      let shift = 42n;
      for (let rest = at; rest < end; rest += 1) {
        wide |= BigInt(bytes[rest] & 0x7f) << shift;
        shift += 7n;
        if ((bytes[rest] & 0x80) === 0) {
          return [clampInt(BigInt.asIntN(64, wide)), rest + 1];
        }
      }
      break;
    }
    value += (byte & 0x7f) * scale;
    scale *= 128;
    if ((byte & 0x80) === 0) {
      return [value, at + 1];
    }
  }
  throw new RangeError("varint runs past the end of the message");
};

/** Call `visit` for every field of the message in [start, end). */
const walk = (
  reader: Reader,
  start: number,
  end: number,
  visit: (field: number, value: Field) => void,
): void => {
  let pos = start;
  while (pos < end) {
    const [key, afterKey] = readVarint(reader.bytes, pos, end);
    pos = afterKey;
    const field = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === WIRE_VARINT) {
      const [value, next] = readVarint(reader.bytes, pos, end);
      pos = next;
      visit(field, { wire, value });
    } else if (wire === WIRE_LENGTH) {
      const [length, next] = readVarint(reader.bytes, pos, end);
      if (next + length > end) {
        throw new RangeError("field runs past the end of the message");
      }
      visit(field, { wire, start: next, end: next + length });
      pos = next + length;
    } else if (wire === WIRE_FIXED64 || wire === WIRE_FIXED32) {
      visit(field, { wire, at: pos });
      pos += wire === WIRE_FIXED64 ? 8 : 4;
    } else {
      throw new RangeError("unsupported protobuf wire type");
    }
  }
  if (pos !== end) {
    throw new RangeError("message overran its declared length");
  }
};

const text = (reader: Reader, field: Field): string =>
  field.wire === WIRE_LENGTH
    ? decoder.decode(reader.bytes.subarray(field.start, field.end))
    : "";

/** A repeated integer field arrives packed or one varint at a time. */
const pushInts = (reader: Reader, field: Field, into: number[]): void => {
  if (field.wire === WIRE_VARINT) {
    into.push(field.value);
  } else if (field.wire === WIRE_LENGTH) {
    let pos = field.start;
    while (pos < field.end) {
      const [value, next] = readVarint(reader.bytes, pos, field.end);
      into.push(value);
      pos = next;
    }
  }
};

const pushFloats = (reader: Reader, field: Field, into: number[]): void => {
  if (field.wire === WIRE_FIXED32) {
    into.push(reader.view.getFloat32(field.at, true));
  } else if (field.wire === WIRE_LENGTH) {
    for (let pos = field.start; pos < field.end; pos += 4) {
      into.push(reader.view.getFloat32(pos, true));
    }
  }
};

const readTensor = (reader: Reader, start: number, end: number): OnnxTensor => {
  const tensor: OnnxTensor = {
    name: "",
    dims: [],
    dataType: 0,
    raw: new Uint8Array(0),
    values: [],
  };
  walk(reader, start, end, (field, value) => {
    if (field === 1) {
      pushInts(reader, value, tensor.dims);
    } else if (field === 2 && value.wire === WIRE_VARINT) {
      tensor.dataType = value.value;
    } else if (field === 4) {
      pushFloats(reader, value, tensor.values);
    } else if (field === 5 || field === 7) {
      pushInts(reader, value, tensor.values);
    } else if (field === 8) {
      tensor.name = text(reader, value);
    } else if (field === 9 && value.wire === WIRE_LENGTH) {
      tensor.raw = reader.bytes.subarray(value.start, value.end);
    } else if (field === 13 || field === 14) {
      throw new RangeError("external tensor data is not supported");
    }
  });
  return tensor;
};

const readAttribute = (
  reader: Reader,
  start: number,
  end: number,
): [string, OnnxAttribute | undefined] => {
  let name = "";
  let int: number | undefined;
  let float: number | undefined;
  let string: string | undefined;
  let tensor: OnnxTensor | undefined;
  const ints: number[] = [];
  const floats: number[] = [];
  let type = 0;
  walk(reader, start, end, (field, value) => {
    if (field === 1) {
      name = text(reader, value);
    } else if (field === 2 && value.wire === WIRE_FIXED32) {
      float = reader.view.getFloat32(value.at, true);
    } else if (field === 3 && value.wire === WIRE_VARINT) {
      int = value.value;
    } else if (field === 4) {
      string = text(reader, value);
    } else if (field === 5 && value.wire === WIRE_LENGTH) {
      tensor = readTensor(reader, value.start, value.end);
    } else if (field === 7) {
      pushFloats(reader, value, floats);
    } else if (field === 8) {
      pushInts(reader, value, ints);
    } else if (field === 20 && value.wire === WIRE_VARINT) {
      type = value.value;
    }
  });
  // AttributeProto.AttributeType: FLOAT 1, INT 2, STRING 3, TENSOR 4, FLOATS 6, INTS 7.
  const byType: Record<number, OnnxAttribute | undefined> = {
    1: { kind: "float", value: float ?? 0 },
    2: { kind: "int", value: int ?? 0 },
    3: { kind: "string", value: string ?? "" },
    4: tensor && { kind: "tensor", value: tensor },
    6: { kind: "floats", value: floats },
    7: { kind: "ints", value: ints },
  };
  if (type !== 0) {
    return [name, byType[type]];
  }
  // Files written before `type` existed: take whichever field is present.
  const guessed: OnnxAttribute | undefined =
    tensor !== undefined
      ? { kind: "tensor", value: tensor }
      : string !== undefined
        ? { kind: "string", value: string }
        : int !== undefined
          ? { kind: "int", value: int }
          : float !== undefined
            ? { kind: "float", value: float }
            : ints.length > 0
              ? { kind: "ints", value: ints }
              : floats.length > 0
                ? { kind: "floats", value: floats }
                : undefined;
  return [name, guessed];
};

const readNode = (reader: Reader, start: number, end: number): OnnxNode => {
  const node: OnnxNode = {
    name: "",
    opType: "",
    domain: "",
    inputs: [],
    outputs: [],
    attributes: {},
  };
  walk(reader, start, end, (field, value) => {
    if (field === 1) {
      node.inputs.push(text(reader, value));
    } else if (field === 2) {
      node.outputs.push(text(reader, value));
    } else if (field === 3) {
      node.name = text(reader, value);
    } else if (field === 4) {
      node.opType = text(reader, value);
    } else if (field === 5 && value.wire === WIRE_LENGTH) {
      const [name, attribute] = readAttribute(reader, value.start, value.end);
      if (attribute !== undefined) {
        node.attributes[name] = attribute;
      }
    } else if (field === 7) {
      node.domain = text(reader, value);
    }
  });
  return node;
};

/** ValueInfoProto > TypeProto > Tensor > TensorShapeProto, four messages deep. */
const readValueInfo = (
  reader: Reader,
  start: number,
  end: number,
): OnnxValueInfo => {
  const info: OnnxValueInfo = { name: "", elemType: 0, shape: [] };
  walk(reader, start, end, (field, value) => {
    if (field === 1) {
      info.name = text(reader, value);
    } else if (field === 2 && value.wire === WIRE_LENGTH) {
      walk(reader, value.start, value.end, (typeField, type) => {
        if (typeField !== 1 || type.wire !== WIRE_LENGTH) {
          return;
        }
        walk(reader, type.start, type.end, (tensorField, tensor) => {
          if (tensorField === 1 && tensor.wire === WIRE_VARINT) {
            info.elemType = tensor.value;
          } else if (tensorField === 2 && tensor.wire === WIRE_LENGTH) {
            walk(reader, tensor.start, tensor.end, (shapeField, dim) => {
              if (shapeField !== 1 || dim.wire !== WIRE_LENGTH) {
                return;
              }
              let size = -1;
              walk(reader, dim.start, dim.end, (dimField, dimValue) => {
                if (dimField === 1 && dimValue.wire === WIRE_VARINT) {
                  size = dimValue.value;
                }
              });
              info.shape.push(size);
            });
          }
        });
      });
    }
  });
  return info;
};

/**
 * Parse a ModelProto. Initializer bytes stay views into `bytes`, so the caller
 * must keep the buffer alive and unmodified for as long as the model is used.
 */
export const readOnnx = (bytes: Uint8Array): OnnxModel => {
  const reader: Reader = {
    bytes,
    view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
  };
  const model: OnnxModel = {
    opset: 0,
    nodes: [],
    initializers: new Map(),
    inputs: [],
    outputs: [],
  };
  walk(reader, 0, bytes.length, (field, value) => {
    if (value.wire !== WIRE_LENGTH) {
      return;
    }
    if (field === 8) {
      let domain = "";
      let version = 0;
      walk(reader, value.start, value.end, (opsetField, opset) => {
        if (opsetField === 1) {
          domain = text(reader, opset);
        } else if (opsetField === 2 && opset.wire === WIRE_VARINT) {
          version = opset.value;
        }
      });
      if (domain === "" || domain === "ai.onnx") {
        model.opset = version;
      }
    } else if (field === 7) {
      walk(reader, value.start, value.end, (graphField, item) => {
        if (item.wire !== WIRE_LENGTH) {
          return;
        }
        if (graphField === 1) {
          model.nodes.push(readNode(reader, item.start, item.end));
        } else if (graphField === 5) {
          const tensor = readTensor(reader, item.start, item.end);
          model.initializers.set(tensor.name, tensor);
        } else if (graphField === 11) {
          model.inputs.push(readValueInfo(reader, item.start, item.end));
        } else if (graphField === 12) {
          model.outputs.push(readValueInfo(reader, item.start, item.end));
        }
      });
    }
  });
  // Opset 8 and earlier listed initializers among the graph inputs.
  model.inputs = model.inputs.filter(
    (input) => !model.initializers.has(input.name),
  );
  return model;
};

const F16_EXPONENT_BIAS = 15;

/** Decode one IEEE half float from its 16 bits. */
export const halfToFloat = (bits: number): number => {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >> 10) & 0x1f;
  const fraction = bits & 0x3ff;
  if (exponent === 0) {
    return sign * fraction * 2 ** (1 - F16_EXPONENT_BIAS - 10);
  }
  if (exponent === 0x1f) {
    return fraction === 0 ? sign * Infinity : NaN;
  }
  return sign * (1 + fraction / 1024) * 2 ** (exponent - F16_EXPONENT_BIAS);
};

let halfTable: Float32Array | undefined;

/** All 65,536 half floats decoded once: weight loading is a table lookup. */
const halfLookup = (): Float32Array => {
  if (halfTable === undefined) {
    halfTable = new Float32Array(0x1_0000);
    for (let bits = 0; bits < 0x1_0000; bits += 1) {
      halfTable[bits] = halfToFloat(bits);
    }
  }
  return halfTable;
};

const scratch = new Float32Array(1);
const scratchBits = new Uint32Array(scratch.buffer);

/** Encode a number as an IEEE half float, rounding to nearest even. */
export const floatToHalf = (value: number): number => {
  scratch[0] = value;
  const bits = scratchBits[0];
  const sign = (bits >>> 16) & 0x8000;
  const exponent = ((bits >>> 23) & 0xff) - 127 + F16_EXPONENT_BIAS;
  const fraction = bits & 0x7f_ffff;
  if (exponent >= 0x1f) {
    // Overflow, infinity or NaN.
    const isNan = ((bits >>> 23) & 0xff) === 0xff && fraction !== 0;
    return sign | 0x7c00 | (isNan ? 0x200 : 0);
  }
  if (exponent <= 0) {
    if (exponent < -10) {
      return sign;
    }
    const mantissa = fraction | 0x80_0000;
    const shift = 14 - exponent;
    const half = mantissa >>> shift;
    const remainder = mantissa & ((1 << shift) - 1);
    const midpoint = 1 << (shift - 1);
    const roundUp =
      remainder > midpoint || (remainder === midpoint && (half & 1) === 1);
    return sign | (half + (roundUp ? 1 : 0));
  }
  const half = (exponent << 10) | (fraction >>> 13);
  const remainder = fraction & 0x1fff;
  const roundUp =
    remainder > 0x1000 || (remainder === 0x1000 && (half & 1) === 1);
  // A carry out of the fraction lands in the exponent, which is the right answer.
  return sign | (half + (roundUp ? 1 : 0));
};

/** Half-float bits for a whole array, for upload to an f16 storage buffer. */
export const floatsToHalfBits = (values: Float32Array): Uint16Array => {
  const out = new Uint16Array(values.length);
  for (let at = 0; at < values.length; at += 1) {
    out[at] = floatToHalf(values[at]);
  }
  return out;
};

/** Each value rounded to the nearest half float, as it will read back from an f16 buffer. */
export const roundToHalf = (values: Float32Array): Float32Array => {
  const table = halfLookup();
  return values.map((value) => table[floatToHalf(value)]);
};

/**
 * A tensor's elements as numbers the engine can compute with: Float32Array for
 * float types, Int32Array (clamped) for integer and bool types. Always a copy,
 * since `raw` is rarely aligned for a typed-array view.
 */
export const tensorData = (tensor: OnnxTensor): Float32Array | Int32Array => {
  const count = tensor.dims.reduce((product, dim) => product * dim, 1);
  const { raw, dataType } = tensor;
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const useRaw = raw.length > 0;
  if (dataType === ONNX_FLOAT && useRaw) {
    return new Float32Array(raw.slice(0, count * 4).buffer);
  }
  if (dataType === ONNX_FLOAT || dataType === ONNX_DOUBLE) {
    const out = new Float32Array(count);
    for (let at = 0; at < count; at += 1) {
      out[at] = useRaw ? view.getFloat64(at * 8, true) : tensor.values[at];
    }
    return out;
  }
  if (dataType === ONNX_FLOAT16) {
    const out = new Float32Array(count);
    const table = halfLookup();
    for (let at = 0; at < count; at += 1) {
      // Without raw_data, half floats are stored as their bits in int32_data.
      out[at] =
        table[useRaw ? view.getUint16(at * 2, true) : tensor.values[at]];
    }
    return out;
  }
  if (
    dataType === ONNX_INT64 ||
    dataType === ONNX_INT32 ||
    dataType === ONNX_BOOL
  ) {
    const out = new Int32Array(count);
    for (let at = 0; at < count; at += 1) {
      if (!useRaw) {
        out[at] = tensor.values[at];
      } else if (dataType === ONNX_INT64) {
        out[at] = clampInt(view.getBigInt64(at * 8, true));
      } else if (dataType === ONNX_INT32) {
        out[at] = view.getInt32(at * 4, true);
      } else {
        out[at] = raw[at];
      }
    }
    return out;
  }
  throw new RangeError(`unsupported tensor data type ${dataType}`);
};
