import { median } from "./guard.ts";

export const HEIGHT_REF = { window: 15, minValues: 3, reseedCount: 3, reseedSpreadM: 0.15 } as const;
export type HeightRef = {
  accept(heightM: number): void;
  deviated(heightM: number): boolean;
  reference(): number | null;
  eye(): number | null;
  reset(): void;
  readonly size: number;
};

export function createHeightRef(options: Partial<typeof HEIGHT_REF> = {}): HeightRef {
  const { window, minValues, reseedCount, reseedSpreadM } = { ...HEIGHT_REF, ...options };
  let values: number[] = [];
  let deviations: number[] = [];

  return {
    get size() { return values.length; },
    reference() { return values.length >= minValues ? median(values) : null; },
    eye() { return median(values); },

    accept(heightM) {
      values.push(heightM);
      if (values.length > window) values.shift();
      deviations = [];
    },

    deviated(heightM) {
      deviations.push(heightM);
      if (deviations.length > reseedCount) deviations.shift();
      if (deviations.length < reseedCount) return false;
      if (Math.max(...deviations) > Math.min(...deviations) + reseedSpreadM) return false;

      // Acuan baru berlaku mulai fix berikutnya. Fix pemicu tetap ditolak.
      values = deviations;
      deviations = [];
      return true;
    },

    reset() {
      values = [];
      deviations = [];
    },
  };
}
