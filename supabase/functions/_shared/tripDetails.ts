// Helpers for the trip-details pass of generate-itinerary: the summary, budget,
// flights, booking checklist and alternatives, written off the critical path
// while the days are being written.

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

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && s.trim().length > 0) : [];

export interface TripDetailsFallback {
  destination: string;
  dayCount: number;
  noFlight: boolean;
}

/** Shape the details pass's output so the client can always render it — it
 *  maps over these collections without guards (see isRenderableItinerary) —
 *  filling anything missing from `fallback`. `raw` is null when the pass
 *  failed or ran out of time. `extraAssumptions` are appended to
 *  summary.assumptions (planning notes, stay-safety changes, failed days). */
export function completeTripDetails(
  raw: Obj | null,
  fallback: TripDetailsFallback,
  extraAssumptions: string[] = [],
): Obj {
  const src = raw ?? {};
  const missing = raw === null;

  const summary: Obj = isObj(src.summary) ? { ...src.summary } : {};
  if (typeof summary.destination !== "string" || !summary.destination) summary.destination = fallback.destination;
  if (typeof summary.duration !== "string" || !summary.duration) {
    summary.duration = `${fallback.dayCount} day${fallback.dayCount === 1 ? "" : "s"}`;
  }
  summary.highlights = strings(summary.highlights);
  summary.assumptions = [
    ...strings(summary.assumptions),
    ...(missing
      ? ["The budget, flights and booking checklist could not be prepared in time — regenerate this version to fill them in."]
      : []),
    ...extraAssumptions,
  ];

  const budget: Obj = isObj(src.budget) ? { ...src.budget } : {};
  budget.items = Array.isArray(budget.items) ? budget.items.filter(isObj) : [];
  if (typeof budget.total !== "string") budget.total = typeof summary.totalBudget === "string" ? summary.totalBudget : "";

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
