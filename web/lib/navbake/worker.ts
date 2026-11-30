import { bakeWalkable, type BakeInput, type BakeOutput } from "./bake.ts";

/** Pesan balasan Web Worker untuk setiap permintaan bake walkable. */
export type WorkerResponse =
  | { ok: true; out: BakeOutput }
  | { ok: false; error: string };

type WorkerScope = {
  onmessage: ((event: MessageEvent<BakeInput>) => void) | null;
  postMessage(message: WorkerResponse): void;
};

const workerSelf = globalThis as unknown as WorkerScope;

let running = false;
let pending: BakeInput | null = null;

async function drain(): Promise<void> {
  running = true;
  try {
    while (pending !== null) {
      const next = pending;
      pending = null;
      try {
        const out = await bakeWalkable(next);
        workerSelf.postMessage({ ok: true, out });
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        workerSelf.postMessage({ ok: false, error });
      }
    }
  } finally {
    running = false;
  }
}

workerSelf.onmessage = (event: MessageEvent<BakeInput>) => {
  // Hanya satu bake berjalan; permintaan terbaru menggantikan yang menunggu.
  pending = event.data;
  if (!running) {
    void drain();
  }
};
