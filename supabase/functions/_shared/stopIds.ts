// Stable stop ids, server side. Mirrors src/lib/stopIds.ts (the browser mints
// ids before it saves a trip it is sharing; this fills any it missed, so a
// snapshot never goes out with an id-less stop). Keep the two in step.
//
// Itineraries arrive as untrusted JSON, so everything here is structural.

type Json = Record<string, unknown>;

const ID_PATTERN = /^s[0-9a-z]{10}$/;

export const isStopId = (v: unknown): v is string => typeof v === "string" && ID_PATTERN.test(v);

export const mintStopId = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return "s" + Array.from(bytes, b => (b % 36).toString(36)).join("");
};

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export type StopKind = "activity" | "dining";

export interface StopRef {
  id: string;
  name: string;
  kind: StopKind;
  dayNumber: number;
  /** Index into days[] (dayNumber can repeat or skip on odd data). */
  dayIdx: number;
  periodLabel: string;
  periodIdx: number;
  itemIdx: number;
  stop: Json;
}

/** Every stop that has an id, in day/period order, activities before dining. */
export function listStops(itinerary: unknown): StopRef[] {
  const out: StopRef[] = [];
  if (!isObj(itinerary)) return out;
  arr(itinerary.days).forEach((day, dayIdx) => {
    if (!isObj(day)) return;
    const dayNumber = typeof day.dayNumber === "number" ? day.dayNumber : dayIdx + 1;
    arr(day.periods).forEach((period, periodIdx) => {
      if (!isObj(period)) return;
      const periodLabel = typeof period.label === "string" ? period.label : "";
      for (const kind of ["activity", "dining"] as const) {
        arr(kind === "activity" ? period.activities : period.dining).forEach((stop, itemIdx) => {
          if (!isObj(stop) || !isStopId(stop.id)) return;
          out.push({
            id: stop.id, name: typeof stop.name === "string" ? stop.name : "", kind,
            dayNumber, dayIdx, periodLabel, periodIdx, itemIdx, stop,
          });
        });
      }
    });
  });
  return out;
}

/**
 * A copy of the itinerary with an id on every stop; existing ids are kept and
 * a repeated one is re-minted. `minted` is 0 when nothing changed, and then
 * `itinerary` is the input object itself.
 */
export function ensureStopIds<T>(itinerary: T): { itinerary: T; minted: number } {
  if (!isObj(itinerary)) return { itinerary, minted: 0 };
  const seen = new Set<string>();
  let minted = 0;
  const fix = (stop: unknown) => {
    if (!isObj(stop)) return stop;
    if (isStopId(stop.id) && !seen.has(stop.id)) {
      seen.add(stop.id);
      return stop;
    }
    let id = mintStopId();
    while (seen.has(id)) id = mintStopId();
    seen.add(id);
    minted++;
    return { ...stop, id };
  };
  const days = arr(itinerary.days).map(day => {
    if (!isObj(day)) return day;
    return {
      ...day,
      periods: arr(day.periods).map(period => {
        if (!isObj(period)) return period;
        return {
          ...period,
          activities: arr(period.activities).map(fix),
          ...(Array.isArray(period.dining) ? { dining: period.dining.map(fix) } : {}),
        };
      }),
    };
  });
  return minted ? { itinerary: { ...itinerary, days } as T, minted } : { itinerary, minted: 0 };
}
