// Helpers for the trip-details pass of generate-itinerary: the summary, budget,
// flights, booking checklist and alternatives, written off the critical path
// while the days are being written.

import { mergeNotes } from "./tripNotes.ts";

export type Settled<T> =
  | { ok: true; value: T }
  | { ok: false; timedOut: boolean; error?: unknown };

/** Wait for `promise`, but no later than `deadline` (epoch ms). Never rejects:
 *  the isolate is killed at a fixed wall clock, so anything still running at
 *  the deadline is abandoned and the caller ships what it has instead. */
export async function settleBy<T>(promise: Promise<T>, deadline: number): Promise<Settled<T>> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    // Already finished work is still worth taking. One macrotask tick lets a
    // settled promise win the race through its .then() hops.
    const ready = await Promise.race([
      promise.then(value => ({ ok: true as const, value }), error => ({ ok: false as const, timedOut: false, error })),
      new Promise<null>(resolve => setTimeout(() => resolve(null), 0)),
    ]);
    return ready ?? { ok: false, timedOut: true };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Settled<T>>(resolve => {
    timer = setTimeout(() => resolve({ ok: false, timedOut: true }), remaining);
  });
  try {
    return await Promise.race([
      promise.then(
        value => ({ ok: true as const, value }),
        error => ({ ok: false as const, timedOut: false, error }),
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Wait for `main` until `deadline`, with something to fall back on: if it is
 *  still going (or has failed) at `backupAt`, `startBackup` runs beside it. The
 *  main answer is used whenever it is back in time, even after the backup's.
 *  Never rejects. */
export async function settleWithBackup<T>(
  main: Promise<T>,
  startBackup: () => Promise<T>,
  backupAt: number,
  deadline: number,
): Promise<Settled<T> & { usedBackup: boolean }> {
  const early = await settleBy(main, Math.min(backupAt, deadline));
  if (early.ok) return { ...early, usedBackup: false };
  if (Date.now() >= deadline) return { ...early, usedBackup: false };
  // Settled from the start, so a backup that fails first is never unhandled.
  const backup = settleBy(startBackup(), deadline);
  const late = await settleBy(main, deadline);
  if (late.ok) return { ...late, usedBackup: false };
  const instead = await backup;
  return instead.ok ? { ...instead, usedBackup: true } : { ...late, usedBackup: false };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && s.trim().length > 0) : [];

/** Of `fields`, the ones an answer left out or wrote in a shape the page
 *  cannot use. A details call sometimes answers with only part of what it was
 *  asked for, and the traveler was then told their flights could not be
 *  prepared in time. */
export function missingFields(answer: Obj | null, fields: string[]): string[] {
  return fields.filter(f => {
    const v = answer?.[f];
    return f === "bookingChecklist" || f === "alternatives" ? !Array.isArray(v) : !isObj(v) || Object.keys(v).length === 0;
  });
}

export interface TripDetailsFallback {
  destination: string;
  dayCount: number;
  noFlight: boolean;
}

/** Shape the details pass's output so the client can always render it — it
 *  maps over these collections without guards (see isRenderableItinerary) —
 *  filling anything missing from `fallback`. `raw` is null when the pass
 *  failed or ran out of time. summary.assumptions is one list from three
 *  sources (see mergeNotes): `mustSay` always ships (a place left out, a stay
 *  changed for safety, a failed day), then `plannerNotes`, then the pass's own. */
export function completeTripDetails(
  raw: Obj | null,
  fallback: TripDetailsFallback,
  mustSay: string[] = [],
  plannerNotes: string[] = [],
): Obj {
  const src = raw ?? {};
  // Parts of the details pass that did not arrive (failed, or not ready in
  // time) — named to the traveler so they know to regenerate.
  const missing = [
    ...(!isObj(src.budget) ? ["budget"] : []),
    ...(!isObj(src.flights) && !fallback.noFlight ? ["flights"] : []),
    ...(!Array.isArray(src.bookingChecklist) ? ["booking checklist"] : []),
  ];

  const summary: Obj = isObj(src.summary) ? { ...src.summary } : {};
  if (typeof summary.destination !== "string" || !summary.destination) summary.destination = fallback.destination;
  if (typeof summary.duration !== "string" || !summary.duration) {
    summary.duration = `${fallback.dayCount} day${fallback.dayCount === 1 ? "" : "s"}`;
  }
  summary.highlights = strings(summary.highlights);
  summary.assumptions = mergeNotes([
    ...(missing.length
      ? [`The ${missing.length > 1 ? `${missing.slice(0, -1).join(", ")} and ${missing[missing.length - 1]}` : missing[0]} could not be prepared in time — regenerate this version to fill ${missing.length > 1 ? "them" : "it"} in.`]
      : []),
    ...mustSay,
  ], plannerNotes, strings(summary.assumptions));

  const budget: Obj = isObj(src.budget) ? { ...src.budget } : {};
  budget.items = Array.isArray(budget.items) ? budget.items.filter(isObj) : [];
  if (typeof budget.total !== "string") budget.total = typeof summary.totalBudget === "string" ? summary.totalBudget : "";
  // The budget pass prices every line per person (see the "costs" part in
  // generate-itinerary); the page multiplies the total out for the group.
  budget.perPerson = true;
  // The summary and the budget are written by separate calls; the budget's
  // own total is the one that adds up, so the summary quotes it.
  if (budget.total) summary.totalBudget = budget.total;

  const flights: Obj = isObj(src.flights) ? { ...src.flights } : {};
  if (fallback.noFlight) {
    flights.skip = true;
    flights.options = [];
  } else {
    flights.options = Array.isArray(flights.options) ? flights.options.filter(isObj) : [];
  }

  const out: Obj = {
    summary,
    budget,
    flights,
    bookingChecklist: Array.isArray(src.bookingChecklist) ? src.bookingChecklist.filter(isObj) : [],
  };
  if (Array.isArray(src.alternatives)) out.alternatives = src.alternatives.filter(isObj);
  return out;
}
