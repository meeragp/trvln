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

// The slider position whose price is closest to a dollar amount: the inverse
// of interpolate, so a price read from the traveler's notes lands on the track
const positionFor = (amount: number, anchors: readonly number[]): number => {
  if (!(amount > 0)) return 0;
  if (amount <= anchors[0]) return 0;
  if (amount >= anchors[anchors.length - 1]) return 100;
  const segment = anchors.findIndex((a, i) => amount >= a && amount <= anchors[i + 1]);
  const lo = anchors[segment];
  const hi = anchors[segment + 1];
  return Math.round(segment * 25 + 25 * Math.log(amount / lo) / Math.log(hi / lo));
};

/** Slider position for a nightly stay cost per person. */
export const stayPosition = (amount: number): number => positionFor(amount, STAY_ANCHORS);

/** Slider position for a round-trip flight cost per person. */
export const flightPosition = (amount: number): number => positionFor(amount, FLIGHT_ANCHORS);

export const formatPrice = (amount: number, atMax: boolean): string =>
  `$${amount.toLocaleString('en-US')}${atMax ? '+' : ''}`;
