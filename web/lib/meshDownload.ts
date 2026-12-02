function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

function parseMeshSize(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/** Baca isi Response per potongan sambil melaporkan progres byte terdekode dan total X-Mesh-Size. */
export async function readWithProgress(
  response: Response,
  onProgress: (loaded: number, total: number | null) => void,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  if (signal.aborted) {
    throw abortError();
  }

  const total = parseMeshSize(response.headers.get("X-Mesh-Size"));
  if (!response.body) {
    const buf = await response.arrayBuffer();
    if (signal.aborted) throw abortError();
    onProgress(buf.byteLength, total);
    return buf;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  let onAbort: (() => void) | null = null;
  const abortPromise = new Promise<never>((_, reject) => {
    onAbort = () => {
      const err = abortError();
      void reader.cancel(err).catch(() => {});
      reject(err);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  abortPromise.catch(() => {});

  try {
    while (true) {
      if (signal.aborted) throw abortError();
      const { done, value } = await Promise.race([reader.read(), abortPromise]);
      if (signal.aborted) throw abortError();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        loaded += value.byteLength;
        onProgress(loaded, total);
      }
    }
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
    try {
      reader.releaseLock();
    } catch {}
  }

  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}
