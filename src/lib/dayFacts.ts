// The day in three numbers, shown under its title instead of prose: when to
// check out, roughly what the day costs each person, and how much of it is
// on foot. Each is left out when the day doesn't have it or the data can't
// support it — a missing fact beats a made-up one.

import type { ItineraryDay } from "@/types/itinerary";
import { activityKey, describeLeg, diningKey, formatDistance, mainDiningIdx, type DayStop } from "./dayRoute";

// ── Checkout ───────────────────────────────────────────────────────────────

const CHECKOUT = /\bcheck[\s-]?out\b/i;
const CLOCK = /\b\d{1,2}(?::\d{2})?\s?(?:a\.?m\.?|p\.?m\.?)(?![a-z])|\bnoon\b/i;

/** When the day's checkout is: its clock time when the plan gives one, else
 *  the part of the day it falls in. Null on a day with no checkout. */
export function checkoutTime(day: ItineraryDay, dayIdx: number, skip: ReadonlySet<string> = new Set()): string | null {
  for (const [p, period] of (day.periods ?? []).entries()) {
    for (const [i, a] of (period.activities ?? []).entries()) {
      if (skip.has(activityKey(dayIdx, p, i)) || !CHECKOUT.test(a.name ?? "")) continue;
      const time = `${a.name} ${a.description ?? ""} ${a.duration ?? ""}`.match(CLOCK)?.[0];
      return time ? `By ${time}` : period.label;
    }
  }
  return null;
}

// ── Spend ──────────────────────────────────────────────────────────────────

const SYMBOL = String.raw`(?:US\$|CA\$|C\$|A\$|NZ\$|MX\$|\$|€|£|¥|₹|CAD|USD|EUR|GBP|MXN|JPY|AUD|CHF|NZD)`;
const AMOUNT = new RegExp(String.raw`(${SYMBOL})\s?(\d[\d,]*(?:\.\d+)?)(?:\s?(?:–|-|to)\s?${SYMBOL}?\s?(\d[\d,]*(?:\.\d+)?))?`);
const CODE_TO_SYMBOL: Record<string, string> = {
  CAD: "C$", "CA$": "C$", USD: "US$", EUR: "€", GBP: "£", MXN: "MX$", JPY: "¥", AUD: "A$", NZD: "NZ$", CHF: "CHF ",
};
const FREE = /^\s*free\b/i;
const PER_PERSON = /\b(?:per\s+(?:person|adult|head|ticket)|each|apiece|pp)\b|\/\s?(?:person|pp|adult|head)\b/i;
const FOR_TWO = /\bfor\s+(?:two|2)\b|\b(?:per|\/)\s?couple\b/i;
const PER_GROUP = /\b(?:per|\/)\s?(?:vehicle|car|group|room|table|family|boat)\b|\bfor\s+(?:the\s+group|everyone)\b/i;

export interface Spend {
  currency: string;
  low: number;
  high: number;
  /** Stops whose price could not be counted (no price, another currency, a group price for an unknown party). */
  uncounted: number;
}

const num = (s: string) => Number(s.replace(/,/g, ""));

/** One price read per person: "C$2–C$15/person" → C$ 2–15; "Free" → 0. */
export function perPerson(price: string, headCount: number | null): { currency?: string; low: number; high: number } | null {
  if (FREE.test(price)) return { low: 0, high: 0 };
  const m = price.match(AMOUNT);
  if (!m) return null;
  const currency = CODE_TO_SYMBOL[m[1]] ?? m[1];
  let low = num(m[2]);
  let high = m[3] ? num(m[3]) : low;
  if (!PER_PERSON.test(price)) {
    const share = FOR_TWO.test(price) ? 2 : PER_GROUP.test(price) ? headCount : 1;
    if (!share) return null;
    low /= share;
    high /= share;
  }
  return { currency, low, high };
}

/**
 * What the day's stops cost each person: its activities and main meals, not
 * the stay or flights. Stops skipped as closed are not counted. Null when
 * nothing on the day has a price to count.
 */
export function daySpend(
  day: ItineraryDay,
  dayIdx: number,
  opts: { skip?: ReadonlySet<string>; headCount?: number | null } = {},
): Spend | null {
  const skip = opts.skip ?? new Set<string>();
  const prices: (string | undefined)[] = [];
  (day.periods ?? []).forEach((period, p) => {
    (period.activities ?? []).forEach((a, i) => { if (!skip.has(activityKey(dayIdx, p, i))) prices.push(a.cost); });
    const meal = mainDiningIdx(period.dining, i => skip.has(diningKey(dayIdx, p, i)));
    if (meal >= 0) prices.push(period.dining![meal].priceRange);
  });

  const read = prices.map(p => (p ? perPerson(p, opts.headCount ?? null) : null));
  // Most stops share one currency; a stray other one is not converted.
  const tally = new Map<string, number>();
  for (const r of read) if (r?.currency) tally.set(r.currency, (tally.get(r.currency) ?? 0) + 1);
  const currency = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!currency) return null;

  let low = 0, high = 0, uncounted = 0;
  for (const r of read) {
    if (!r || (r.currency && r.currency !== currency)) { uncounted++; continue; }
    low += r.low;
    high += r.high;
  }
  return { currency, low: Math.floor(low), high: Math.ceil(high), uncounted };
}

export function formatSpend(s: Spend): string {
  if (s.high === 0) return "Free";
  return s.low === s.high ? `${s.currency}${s.low}` : `${s.currency}${s.low}–${s.high}`;
}

// ── Walking ────────────────────────────────────────────────────────────────

/** Below this the day's walking is not worth a line. */
const WALK_SHOWN_KM = 0.15;

/** The legs between consecutive pinned stops that are walks, added up. */
export function dayWalking(stops: DayStop[], miles?: boolean): { distance: string; minutes: number } | null {
  let km = 0;
  let minutes = 0;
  for (let i = 1; i < stops.length; i++) {
    const from = stops[i - 1].coords;
    const to = stops[i].coords;
    if (!from || !to) continue;
    const leg = describeLeg(from, to);
    if (!leg.walkable) continue;
    km += leg.km;
    minutes += leg.minutes;
  }
  return km < WALK_SHOWN_KM ? null : { distance: formatDistance(km, miles), minutes };
}
