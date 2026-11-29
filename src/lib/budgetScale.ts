// The budget sliders store a 0–100 position. These turn a position into a
// dollar figure so the slider can move in small steps and still read as a
// price. Each quarter of the track spans one tier (Budget, Moderate, …) and
// prices grow geometrically inside it, so a step near the cheap end moves a
// few dollars and a step near the top moves more.
//
// Mirrored in supabase/functions/_shared/tripPreferences.ts — keep in sync.

const STAY_ANCHORS = [20, 50, 100, 200, 500] as const;
const FLIGHT_ANCHORS = [100, 300, 600, 1000, 2500] as const;

const interpolate = (value: number, anchors: readonly number[]): number => {
  const v = Math.min(100, Math.max(0, value));
  const segment = Math.min(anchors.length - 2, Math.floor(v / 25));
  const t = (v - segment * 25) / 25;
  const lo = anchors[segment];
  const hi = anchors[segment + 1];
  return lo * Math.pow(hi / lo, t);
};

const roundPrice = (amount: number): number => {
  const unit = amount < 100 ? 5 : amount < 300 ? 10 : amount < 1000 ? 25 : 50;
  return Math.round(amount / unit) * unit;
};

/** Approximate nightly stay cost per person for a slider position. */
export const stayPerNight = (value: number): number => roundPrice(interpolate(value, STAY_ANCHORS));

/** Approximate round-trip flight cost per person for a slider position. */
export const flightCost = (value: number): number => roundPrice(interpolate(value, FLIGHT_ANCHORS));

export const formatPrice = (amount: number, atMax: boolean): string =>
  `$${amount.toLocaleString('en-US')}${atMax ? '+' : ''}`;
