import { timingSafeEqual as nodeTimingSafeEqual } from "node:crypto";

type TimingSafeEqual = (
  a: ArrayBuffer | ArrayBufferView,
  b: ArrayBuffer | ArrayBufferView,
) => boolean;

function toBytes(value: ArrayBuffer | ArrayBufferView): Uint8Array {
  return value instanceof ArrayBuffer
    ? new Uint8Array(value)
    : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}

const subtle = crypto.subtle as SubtleCrypto & {
  timingSafeEqual?: TimingSafeEqual;
};

if (typeof subtle.timingSafeEqual !== "function") {
  subtle.timingSafeEqual = (a, b) => {
    const left = toBytes(a);
    const right = toBytes(b);
    if (left.byteLength !== right.byteLength) {
      return false;
    }
    return nodeTimingSafeEqual(left, right);
  };
}
