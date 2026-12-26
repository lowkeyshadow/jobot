export const DEFAULT_MAX_JSON_BYTES = 256 * 1024;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type BoundedJsonResult =
  | { ok: true; data: unknown }
  | { ok: false; status: 400 | 413; error: "invalid_json" | "payload_too_large" };

/**
 * Read and parse a JSON request body while enforcing a strict byte limit.
 * Checks Content-Length first and streams chunks to abort early on oversized
 * or chunked payloads before calling JSON.parse.
 */
export async function readBoundedJsonBody(
  request: Request,
  maxBytes: number = DEFAULT_MAX_JSON_BYTES,
): Promise<BoundedJsonResult> {
  const safeMaxBytes = Number.isFinite(maxBytes)
    ? Math.max(1, Math.floor(maxBytes))
    : DEFAULT_MAX_JSON_BYTES;

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const parsedLength = Number.parseInt(contentLengthHeader.trim(), 10);
    if (Number.isFinite(parsedLength) && parsedLength > safeMaxBytes) {
      return { ok: false, status: 413, error: "payload_too_large" };
    }
  }

  let rawText: string;
  try {
    if (request.body && typeof request.body.getReader === "function") {
      const reader = request.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          if (!value) {
            continue;
          }
          totalBytes += value.byteLength;
          if (totalBytes > safeMaxBytes) {
            await reader.cancel().catch(() => undefined);
            return { ok: false, status: 413, error: "payload_too_large" };
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      rawText = new TextDecoder("utf-8").decode(combined);
    } else {
      rawText = await request.text();
      if (new TextEncoder().encode(rawText).byteLength > safeMaxBytes) {
        return { ok: false, status: 413, error: "payload_too_large" };
      }
    }
  } catch {
    return { ok: false, status: 400, error: "invalid_json" };
  }

  try {
    const data: unknown = JSON.parse(rawText);
    return { ok: true, data };
  } catch {
    return { ok: false, status: 400, error: "invalid_json" };
  }
}
