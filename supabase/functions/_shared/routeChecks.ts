// Whether the trip can actually be done in the order it is planned, checked on
// the plan (pass 1) before anything is written from it, and the repair when it
// cannot: days reordered, or a night moved to a lower town.
//
// The traveler usually does not know to ask. Someone who saves a video of
// Rainbow Mountain has no idea it is at 5,000 m, or that sleeping a few nights
// lower first is what makes it a good day rather than a sick one. So the
// planner records how high each day sleeps and climbs, this file holds that
// against what a body can do, and the route pass fixes what fails.
//
// The answer to altitude is to acclimatise, not to stay low: a problem here
// means a day needs more in front of it, never that it should go. So a repair
// that takes the high day out is turned down, however well it then scores.
//
// Self-contained apart from planChecks (no remote imports), so its tests run
// anywhere.

import { anchorTokens, type PlanDay, type PlanStay, sameActivity, samePlace, placeKey, staysFromNights } from "./planChecks.ts";

export interface RouteDay extends PlanDay {
  /** Metres above sea level where the traveler sleeps that night. Written only
   *  when it is high enough to matter, so absent means low. */
  sleepAltitudeM?: number;
  /** The highest point the day reaches, in metres. Absent means low. */
  highestPointM?: number;
  /** Hours from setting out to being done: travel and outings together. */
  hoursOut?: number;
  /** On the last day: separate journeys that must work before the flight home. */
  journeysBeforeFlightHome?: number;
  /** On the last day: hours by road, rail or water from that morning's bed to
   *  the airport the flight home leaves from. */
  hoursToFlightHome?: number;
  dining?: Record<string, unknown>;
  [key: string]: unknown;
}

// Limits, after the CDC Yellow Book's advice on acclimatization: avoid going
// from low ground to sleeping above about 2,750 m in one day, and once up
// there raise the sleeping altitude slowly (500 m a night). Both are set a
// little looser here, so an ordinary first night at 2,800 m or a trek's normal
// stage is not reported as a fault.
const FIRST_NIGHT_MAX_M = 3000;
const NIGHTLY_GAIN_MAX_M = 700;
// A night at or above this counts towards being acclimatised.
const ACCLIMATISING_M = 2400;
// Acclimatisation fades after a week or so back down low.
const LOOKBACK_NIGHTS = 7;
// How many such nights a day this high should come after.
const HIGH_DAYS = [{ above: 4800, nights: 3 }, { above: 4000, nights: 2 }];
const TOO_LONG_H = 14;
// From here on, one hold-up on the way can cost the flight home. A place to
// start looking, not a limit: the route pass weighs it for this trip.
const LONG_WAY_TO_FLIGHT_H = 3;

export interface RouteProblem {
  dayNumber: number;
  /** For the day's writer, phrased as what to do if the route stays as it is. */
  finding: string;
  /** Whether someone could get ill. The only kind that can veto a new order:
   *  the rest depends on the place and the traveler, so it is for the route
   *  pass to weigh. */
  health: boolean;
}

const healthRisks = (days: RouteDay[]) => checkRoute(days).filter(p => p.health).length;

// A number, or a string the model put its unit in ("3,400 m").
const num = (v: unknown): number => {
  const n = typeof v === "string" ? parseFloat(v.replace(/,/g, "")) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const metres = (n: number) => `${Math.round(n).toLocaleString("en-US")} m`;

/** What is wrong with the order of the days, worst kinds first. Each problem
 *  names only its own day, so findingsForDays routes it to that day's writer. */
export function checkRoute(days: RouteDay[]): RouteProblem[] {
  const problems: RouteProblem[] = [];
  const sleeps = days.map(d => num(d?.sleepAltitudeM));
  days.forEach((day, i) => {
    const dayNumber = i + 1;
    const before = sleeps.slice(Math.max(0, i - LOOKBACK_NIGHTS), i);
    const nightsUp = before.filter(m => m >= ACCLIMATISING_M).length;
    const highestSlept = Math.max(0, ...before);

    const high = num(day?.highestPointM);
    const rule = HIGH_DAYS.find(r => high >= r.above);
    if (rule && nightsUp < rule.nights) {
      problems.push({
        dayNumber,
        health: true,
        finding: `Day ${dayNumber}: it climbs to ${metres(high)} after ${nightsUp === 0 ? "no nights" : nightsUp === 1 ? "one night" : `${nightsUp} nights`} at altitude. ` +
          `It stays in the trip: help it go well. Keep the walk unhurried, the time at the top short and the rest of the day easy, and say in the description how high it is and to turn back if a headache or nausea starts.`,
      });
    }

    // The last day goes home rather than to bed.
    const sleep = i === days.length - 1 && days.length > 1 ? 0 : sleeps[i];
    if (sleep > FIRST_NIGHT_MAX_M) {
      if (nightsUp === 0) {
        problems.push({
          dayNumber,
          health: true,
          finding: `Day ${dayNumber}: the first night at altitude is already at ${metres(sleep)}. ` +
            `Make the hours after arriving slow and flat, with no climb or hard outing, and say why.`,
        });
      } else if (sleep - highestSlept > NIGHTLY_GAIN_MAX_M) {
        problems.push({
          dayNumber,
          health: true,
          finding: `Day ${dayNumber}: the night is at ${metres(sleep)}, ${metres(sleep - highestSlept)} higher than any night before it. Keep the day's effort low once there.`,
        });
      }
    }

    const hours = num(day?.hoursOut);
    if (hours > TOO_LONG_H) {
      problems.push({
        dayNumber,
        health: false,
        finding: `Day ${dayNumber}: travel and outings add up to about ${Math.round(hours)} hours. Leave out whatever is not the point of the day.`,
      });
    }
  });
  const journeys = num(days[days.length - 1]?.journeysBeforeFlightHome);
  if (days.length > 1 && journeys >= 2) {
    problems.push({
      dayNumber: days.length,
      health: false,
      finding: `Day ${days.length}: ${journeys} separate journeys have to work before the flight home. ` +
        `Plan nothing else, take the earliest of each, and say in the overview to fly home as late as possible, on one ticket where it can be.`,
    });
  }
  // One long drive is a single journey, so the count above says nothing of it
  // (live trips woke in Huacachina, 4-5 hours by road from the flight home).
  const toFlight = num(days[days.length - 1]?.hoursToFlightHome);
  if (days.length > 1 && toFlight >= LONG_WAY_TO_FLIGHT_H) {
    problems.push({
      dayNumber: days.length,
      health: false,
      finding: `Day ${days.length}: it wakes about ${Math.round(toFlight)} hours by land or water from the flight home. ` +
        `Plan nothing else, set out early with hours to spare, and say in the overview to take a flight late in the day.`,
    });
  }
  return problems;
}

/** What a traveler should know about how high this trip goes, or null when it
 *  stays low. Names no day, so the page shows it with the trip-wide notes. */
export function altitudeNote(days: RouteDay[]): string | null {
  const sleep = Math.max(0, ...days.map(d => num(d?.sleepAltitudeM)));
  const high = Math.max(0, ...days.map(d => num(d?.highestPointM)));
  if (sleep < 2500 && high < 3500) return null;
  const both = (m: number) => `${metres(Math.round(m / 10) * 10)} (${(Math.round(m * 3.28084 / 100) * 100).toLocaleString("en-US")} ft)`;
  const how = sleep >= 2500 && high > sleep + 300
    ? `The trip sleeps as high as ${both(sleep)} and climbs to ${both(high)}`
    : sleep >= 2500 ? `The trip sleeps as high as ${both(sleep)}` : `The trip climbs to ${both(high)}`;
  return `${how}: ask a doctor about altitude medicine before you leave, take the first day up high slowly, and go down if a headache or nausea gets worse.`;
}

// ── The repair ──────────────────────────────────────────────────────────────

export interface RouteFix {
  /** Today's day numbers in their new order. */
  order?: unknown;
  /** What decides the order, for the days' writers. */
  routeSummary?: unknown;
  /** Days whose content changes, keyed by their NEW dayNumber. */
  days?: unknown;
}

export interface FixedRoute {
  days: RouteDay[];
  stays: PlanStay[];
  /** order[i] is the old day number now at day i + 1. */
  order: number[];
  /** New day numbers whose content was rewritten. */
  patched: Set<number>;
  routeSummary?: string;
}

const PATCH_TEXT = ["title", "location", "area", "transitNote"] as const;

/** Apply the route pass's answer to a copy of the plan. Returns the reason it
 *  was turned down when it is unusable or leaves the trip no better: a model's
 *  repair is only taken when the checks agree with it. `fixedDays` are day
 *  numbers that cannot move (an event on a date). */
export function applyRouteFix(
  days: RouteDay[],
  stays: PlanStay[],
  fix: RouteFix,
  fixedDays: number[] = [],
): FixedRoute | { rejected: string } {
  const n = days.length;
  const identity = days.map((_, i) => i + 1);
  const order = Array.isArray(fix.order) && fix.order.length > 0 ? fix.order.map(Number) : identity;
  if (order.length !== n || [...order].sort((a, b) => a - b).some((d, i) => d !== i + 1)) {
    return { rejected: "the order is not every day exactly once" };
  }
  // The flights and the arrival and departure plans hang on these two.
  if (order[0] !== 1 || order[n - 1] !== n) return { rejected: "it moves the first or last day" };
  if (fixedDays.some(d => order[d - 1] !== d)) return { rejected: "it moves a day with a fixed event" };

  // The base each night belongs to, in the plan's own order.
  const nights: (PlanStay | null)[] = stays.flatMap(s => Array.from({ length: Math.max(0, Math.round(Number(s?.nights) || 0)) }, () => s));
  if (nights.length !== n && nights.length !== n - 1) return { rejected: "the stays do not cover the trip's nights" };
  if (nights.length === n - 1) nights.push(null);

  const out: RouteDay[] = order.map((d, i) => ({ ...days[d - 1], dayNumber: i + 1 }));
  const outNights = order.map(d => nights[d - 1]);
  const patched = new Set<number>();

  for (const raw of Array.isArray(fix.days) ? fix.days : []) {
    const patch = (raw ?? {}) as Record<string, unknown>;
    const at = Number(patch.dayNumber) - 1;
    if (!Number.isInteger(at) || at < 0 || at >= n) return { rejected: "it rewrites a day the trip does not have" };
    if (fixedDays.includes(at + 1)) return { rejected: "it rewrites a day with a fixed event" };
    const day = out[at];
    const was = { ...day };
    for (const key of PATCH_TEXT) {
      if (typeof patch[key] === "string") day[key] = (patch[key] as string).trim() || undefined;
    }
    const anchors = Array.isArray(patch.anchors)
      ? patch.anchors.filter((a): a is string => typeof a === "string" && a.trim().length > 0) : [];
    if (anchors.length) day.anchors = anchors.slice(0, 4);
    for (const key of ["sleepAltitudeM", "highestPointM", "hoursOut", "journeysBeforeFlightHome", "hoursToFlightHome"] as const) {
      if (patch[key] !== undefined) day[key] = num(patch[key]) || undefined;
    }
    if (!day.location) return { rejected: "it leaves a day without a place" };

    const moved = !samePlace(placeKey(was.location), placeKey(day.location));
    if (moved) {
      // Without the new altitudes the old ones would be checked against a
      // different town, and a wrong fix could pass.
      if ((num(was.sleepAltitudeM) && patch.sleepAltitudeM === undefined) || (num(was.highestPointM) && patch.highestPointM === undefined)) {
        return { rejected: "it moves a high day without saying how high the new place is" };
      }
      // The day's restaurants are in the town it no longer visits; its writer
      // picks from the research instead.
      day.dining = {};
    }
    // Where the night is spent, which need not be where the day is.
    const sleepsAt = typeof patch.sleepsAt === "string" && patch.sleepsAt.trim() ? patch.sleepsAt.trim() : moved ? day.location : "";
    if (sleepsAt && outNights[at] && !samePlace(placeKey(outNights[at]!.location), placeKey(sleepsAt))) {
      const known = stays.find(s => samePlace(placeKey(s?.location), placeKey(sleepsAt)));
      outNights[at] = known ?? { location: sleepsAt };
    }
    patched.add(at + 1);
  }

  const changed = patched.size > 0 || order.some((d, i) => d !== i + 1);
  if (!changed) return { rejected: "it changes nothing" };

  // "Morning train from Cusco" is wrong once the day before is not in Cusco.
  out.forEach((day, i) => {
    if (i > 0 && order[i - 1] !== order[i] - 1 && !patched.has(i + 1)) delete day.transitNote;
  });

  // Lost high days: the outing gone from the trip, or the trip never going as
  // high again. Compared by words, since a kept one may be reworded.
  const nowDone = out.flatMap(d => d.anchors ?? []).map(anchorTokens);
  for (const day of days) {
    if (num(day.highestPointM) < HIGH_DAYS[HIGH_DAYS.length - 1].above) continue;
    const kept = (day.anchors ?? []).some(a => {
      const was = anchorTokens(a);
      return nowDone.some(t => sameActivity(was, t) || (was.size > 0 && [...was].every(w => t.has(w))));
    });
    if (day.anchors?.length && !kept) return { rejected: `it drops "${day.anchors[0]}" instead of preparing for it` };
  }
  const peak = (list: RouteDay[]) => Math.max(0, ...list.map(d => num(d.highestPointM)));
  if (peak(days) >= HIGH_DAYS[HIGH_DAYS.length - 1].above && peak(out) < peak(days) - 500) {
    return { rejected: "it lowers the trip's high point instead of preparing for it" };
  }

  const before = healthRisks(days);
  const after = healthRisks(out);
  if (after > before) return { rejected: `it is worse for the traveler's health (${before} to ${after} risks)` };

  return { days: out, stays: staysFromNights(outNights), order, patched,
    ...(typeof fix.routeSummary === "string" && fix.routeSummary.trim() ? { routeSummary: fix.routeSummary.trim() } : {}) };
}

/** Notes and findings written about the old order, renumbered for the new
 *  one. One about a day whose content was rewritten is dropped, and so is one
 *  naming a run of days ("Days 3–5"), which may no longer be a run. */
export function renumberDays(texts: string[], fixed: Pick<FixedRoute, "order" | "patched">): string[] {
  const isMoved = fixed.order.some((d, i) => d !== i + 1);
  return texts.flatMap(text => {
    if (isMoved && /\bdays\s*\d/i.test(text)) return [];
    let drop = false;
    const out = text.replace(/\b(day\s*)(\d+)/gi, (whole, word: string, d: string) => {
      const now = fixed.order.indexOf(Number(d)) + 1;
      if (now === 0) return whole;
      if (fixed.patched.has(now)) drop = true;
      return `${word}${now}`;
    });
    return drop ? [] : [out];
  });
}
