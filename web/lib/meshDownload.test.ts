import { test } from "node:test";
import assert from "node:assert/strict";
import { readWithProgress } from "./meshDownload.ts";

function streamResponse(chunks: Uint8Array[], headers: Record<string, string> = {}): Response {
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) {
        controller.enqueue(chunks[i++]);
      } else {
        controller.close();
      }
    },
  });
  return new Response(body, { headers });
}

test("readWithProgress reports monotonic progress, reads X-Mesh-Size, and concatenates chunks", async () => {
  const c1 = new Uint8Array([1, 2, 3, 4]);
  const c2 = new Uint8Array([5, 6]);
  const c3 = new Uint8Array([7, 8, 9]);
  const totalBytes = c1.byteLength + c2.byteLength + c3.byteLength;
  const response = streamResponse([c1, c2, c3], { "X-Mesh-Size": String(totalBytes) });

  const events: Array<{ loaded: number; total: number | null }> = [];
  const controller = new AbortController();
  const buf = await readWithProgress(
    response,
    (loaded, total) => events.push({ loaded, total }),
    controller.signal,
  );

  assert.deepEqual(events, [
    { loaded: 4, total: 9 },
    { loaded: 6, total: 9 },
    { loaded: 9, total: 9 },
  ]);
  for (let i = 1; i < events.length; i++) {
    assert.ok(events[i].loaded >= events[i - 1].loaded);
  }
  assert.equal(events[events.length - 1].loaded, totalBytes);
  assert.deepEqual(new Uint8Array(buf), new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]));
});

test("readWithProgress passes null total when X-Mesh-Size is missing or invalid", async () => {
  for (const headers of [
    {} as Record<string, string>,
    { "X-Mesh-Size": "" },
    { "X-Mesh-Size": "0" },
    { "X-Mesh-Size": "-10" },
    { "X-Mesh-Size": "12.5" },
    { "X-Mesh-Size": "abc" },
    { "X-Mesh-Size": "100px" },
  ]) {
    const response = streamResponse([new Uint8Array([10, 20])], headers);
    const totals: Array<number | null> = [];
    const controller = new AbortController();
    const buf = await readWithProgress(
      response,
      (_loaded, total) => totals.push(total),
      controller.signal,
    );
    assert.deepEqual(totals, [null]);
    assert.deepEqual(new Uint8Array(buf), new Uint8Array([10, 20]));
  }
});

test("readWithProgress rejects with AbortError when aborted during read", async () => {
  let sentFirst = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sentFirst) {
        sentFirst = true;
        controller.enqueue(new Uint8Array([1, 2, 3]));
        return;
      }
      return new Promise(() => {});
    },
  });
  const response = new Response(body, { headers: { "X-Mesh-Size": "10" } });
  const abortController = new AbortController();

  await assert.rejects(
    readWithProgress(
      response,
      () => {
        abortController.abort();
      },
      abortController.signal,
    ),
    (err: unknown) => err instanceof DOMException && err.name === "AbortError",
  );
});

test("readWithProgress rejects with AbortError before reading when signal is already aborted", async () => {
  let pulled = false;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulled = true;
        controller.enqueue(new Uint8Array([1]));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const response = new Response(body, { headers: { "X-Mesh-Size": "1" } });
  const abortController = new AbortController();
  abortController.abort();

  await assert.rejects(
    readWithProgress(response, () => {}, abortController.signal),
    (err: unknown) => err instanceof DOMException && err.name === "AbortError",
  );
  assert.equal(pulled, false);
  assert.equal(response.bodyUsed, false);
});

test("readWithProgress falls back to arrayBuffer when response.body is null", async () => {
  const bytes = new Uint8Array([42, 43, 44, 45]);
  const fakeResponse = {
    body: null,
    headers: new Headers({ "X-Mesh-Size": "4" }),
    arrayBuffer: async () => bytes.buffer.slice(0),
  } as unknown as Response;

  const events: Array<{ loaded: number; total: number | null }> = [];
  const controller = new AbortController();
  const buf = await readWithProgress(
    fakeResponse,
    (loaded, total) => events.push({ loaded, total }),
    controller.signal,
  );
  assert.deepEqual(events, [{ loaded: 4, total: 4 }]);
  assert.deepEqual(new Uint8Array(buf), bytes);
});
