import type { Op } from "./content";

export type ContentQueue = {
  push(ops: Op[]): Promise<void>;
  pending(): number;
  reset(revision: number): void;
};

export function keepHistoryOnReload(
  prevRevision: number | null,
  freshRevision: number,
  cause?: Error,
): boolean {
  return !cause && prevRevision !== null && prevRevision === freshRevision;
}

export function createQueue(
  send: (revision: number, ops: Op[]) => Promise<{ revision: number }>, start: number,
): ContentQueue {
  function fresh(revision: number) {
    return { revision, count: 0, tail: Promise.resolve() };
  }
  let current = fresh(start);
  return {
    push(ops) {
      const queue = current;
      queue.count++;
      // Penolakan diteruskan ke seluruh sisa antrean sampai pemuatan ulang.
      queue.tail = queue.tail.then(async () => {
        if (queue !== current) throw Error("queue reset");
        queue.revision = (await send(queue.revision, ops)).revision;
      }).finally(() => { queue.count--; });
      return queue.tail;
    },
    pending: () => current.count,
    reset: revision => { current = fresh(revision); },
  };
}
