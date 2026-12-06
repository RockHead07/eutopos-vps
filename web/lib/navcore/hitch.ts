export const HITCH_FRAME_MS = 500;
export const SLOW_WORK_MS = 50;
export const MAX_WORK_ITEMS = 8;

export type WorkItem = { label: string; ms: number };

export function createWorkTimer(now: () => number) {
  const slow: WorkItem[] = [];
  return {
    measure<T>(label: string, fn: () => T): T {
      const start = now();
      try {
        return fn();
      } finally {
        const ms = now() - start;
        if (ms >= SLOW_WORK_MS) {
          slow.push({ label, ms });
          slow.sort((a, b) => b.ms - a.ms);
          if (slow.length > MAX_WORK_ITEMS) slow.pop();
        }
      }
    },
    take(): WorkItem[] {
      return slow.splice(0).map(({ label, ms }) => ({ label, ms: Math.round(ms) }));
    },
  };
}
