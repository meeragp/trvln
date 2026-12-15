// How far from home a suggested trip may go.
//
// suggest-themes picks destinations without looking up a single fare, so on
// its own it will trade cost for anything else the traveler said: asked to
// replace Iceland because it is "too cold in winter", it went to Patagonia,
// twice the flight time and price from San Francisco. Distance from the
// departure city is a rough stand-in for flight cost and time, but one that
// can be checked: the prompt states a reach, and every suggestion is measured
// against it (and, for a swap, against the options already offered), with
// one more ask when one lands too far.
//
// Distance is great-circle, so it ignores connections and fares; the bands
// are deliberately generous and only catch the clear misses.

import { type Coords, distanceKm } from "./geocode.ts";

export type Reach = {
  // The farthest a destination should be from the departure city.
  maxKm: number;
  // Why, in words for the prompt: "a moderate flight budget".
  why: string;
};

// Flight budget slider (0-100) → reach. Luxury has no limit.
const BUDGET_BANDS: { upTo: number; km: number; why: string }[] = [
  { upTo: 25, km: 6000, why: "a budget flight budget" },
  { upTo: 50, km: 10000, why: "a moderate flight budget" },
  { upTo: 75, km: 14000, why: "a comfortable flight budget" },
];

export type ReachInput = {
  budgetFlight?: number;
  durationFlexibility?: string;
  durationDays?: number;
  noFlight?: boolean;
  departureCity?: string;
};

const tripDays = (p: ReachInput): number =>
  p.durationFlexibility === "weekend" ? 3
  : p.durationFlexibility === "long-weekend" ? 5
  : p.durationFlexibility === "1-week" ? 7
  : p.durationFlexibility === "2-weeks" ? 14
  : p.durationDays ?? 7;

/** The reach their flight budget and trip length allow, or null for no limit. */
export function flightReach(p: ReachInput): Reach | null {
  if (p.noFlight || !p.departureCity?.trim()) return null;
  const limits: Reach[] = [];
  const band = BUDGET_BANDS.find(b => (p.budgetFlight ?? 50) <= b.upTo);
  if (band) limits.push({ maxKm: band.km, why: band.why });
  const days = tripDays(p);
  if (days <= 3) limits.push({ maxKm: 4000, why: "a trip of only a few days" });
  else if (days <= 5) limits.push({ maxKm: 7000, why: "a trip of under a week" });
  if (limits.length === 0) return null;
  return limits.reduce((a, b) => (b.maxKm < a.maxKm ? b : a));
}

// Roughly how long that is in the air, with a connection: for the prompt only.
const hoursFor = (km: number) => Math.round(km / 800);
const roundKm = (km: number) => Math.round(km / 500) * 500;

/** The prompt line stating the reach. */
export function reachLine(reach: Reach | null, departure: string): string {
  if (!reach) return "";
  return `Flight reach: every destination must be within about ${roundKm(reach.maxKm).toLocaleString("en-US")} km of ${departure} (about ${hoursFor(reach.maxKm)} hours of flying or less), because of ${reach.why}. Closer and cheaper to reach is better.`;
}

export type Placed = { name: string; km: number | null; reason?: string };

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const measured = (xs: Placed[]) => xs.filter((o): o is Placed & { km: number } => o.km !== null);
const tooFarReason = (reason?: string) => /too far|far to fly|long flight|flying|distance/i.test(reason ?? "");
const kmText = (km: number) => `about ${roundKm(km).toLocaleString("en-US")} km away`;

/**
 * The farthest a new option may be.
 * - Always within the reach.
 * - A swap (`replaced` set) is no harder to get to than what it replaces, or
 *   than a typical option on screen, whichever is farther: passing on Iceland
 *   for the cold is no reason to fly twice as far.
 * - An option added beside the others goes no farther than the farthest one
 *   they have seen.
 * - Passed on as too far: closer than it, by a margin.
 */
export function farthestAllowed(
  reach: Reach | null,
  seen: Placed[],
  passed: Placed[],
  replaced?: Placed | null,
): { maxKm: number; why: string } | null {
  const caps: { maxKm: number; why: string }[] = [];
  if (reach) caps.push(reach);
  const onScreen = measured(seen);
  if (replaced) {
    const typical = onScreen.length > 0 ? median(onScreen.map(o => o.km)) : 0;
    const base = Math.max(replaced.km ?? 0, typical);
    if (base > 0) {
      caps.push({
        maxKm: base * 1.15,
        why: replaced.km !== null && replaced.km >= typical
          ? `the option it replaces (${replaced.name}, ${kmText(replaced.km)}): a swap must be no harder to get to`
          : `the options on screen (typically ${kmText(typical)}): a swap must be no harder to get to`,
      });
    }
  } else {
    const known = measured([...seen, ...passed]);
    if (known.length > 0) {
      const farthest = known.reduce((a, b) => (b.km > a.km ? b : a));
      caps.push({ maxKm: farthest.km * 1.15, why: `the options they have already seen (the farthest, ${farthest.name}, is ${kmText(farthest.km)})` });
    }
  }
  for (const p of measured(passed)) {
    if (tooFarReason(p.reason)) caps.push({ maxKm: p.km * 0.85, why: `they passed on ${p.name} as too far (${kmText(p.km)})` });
  }
  if (caps.length === 0) return null;
  return caps.reduce((a, b) => (b.maxKm < a.maxKm ? b : a));
}

/**
 * What to look a destination up by: as written, then just its first town and
 * country. Models name a trip that moves by its anchor towns ("La Fortuna to
 * Puerto Viejo, Costa Rica", "Tepoztlán & Valle de Bravo, Mexico"), which a
 * place search often can't find as a whole.
 */
export function placeQueries(destination: string): string[] {
  const plain = destination.replace(/\(.*?\)/g, "").replace(/\s+/g, " ").trim().replace(/,\s*$/, "");
  const parts = plain.split(",").map(p => p.trim()).filter(Boolean);
  const first = parts[0]?.split(/\s+(?:to|and|&|-|–|—|\/)\s+|\s*&\s*/i)[0]?.trim();
  const simple = first ? [first, ...parts.slice(1)].join(", ") : "";
  return [...new Set([destination.trim(), plain, simple].filter(Boolean))];
}

/** The retry note for themes that landed too far. */
export function tooFarNote(far: { destination: string; km: number }[], limit: { maxKm: number; why: string }, departure: string): string {
  const list = far.map(f => `${f.destination} (about ${roundKm(f.km).toLocaleString("en-US")} km)`).join(", ");
  return `

IMPORTANT: ${list} ${far.length === 1 ? "is" : "are"} too far from ${departure} for this traveler, because of ${limit.why}. Every destination must be within about ${roundKm(limit.maxKm).toLocaleString("en-US")} km of ${departure}. Pick somewhere closer that still fits everything else they asked for.`;
}

export const distanceFrom = (home: Coords | null, place: Coords | null): number | null =>
  home && place ? distanceKm(home, place) : null;
