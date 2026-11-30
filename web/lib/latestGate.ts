/** Penanda permintaan terbaru: balasan dari permintaan yang sudah digantikan atau dibatalkan diabaikan. */
export function latestGate() {
  let current = 0;
  return {
    begin(): () => boolean {
      const id = ++current;
      return () => id === current;
    },
    cancel(): void {
      current++;
    },
  };
}
