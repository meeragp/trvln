import type { DiningOption, ItineraryActivity, ItineraryData } from "@/types/itinerary";

// Stable ids for stops (activities and dining options).
//
// Group feedback hangs reactions and revision diffs on stops, and the UI's own
// keys (d0-p1-a2) are positions, which shift whenever a stop is added, cut or
// moved. So a trip shared for feedback gets an id on every stop, minted once
// and carried through every later version and edit.
//
// Mirrored server-side in supabase/functions/_shared/stopIds.ts (the edge
// functions can't import from src/); keep the two in step.

type Stop = ItineraryActivity | DiningOption;

const ID_PATTERN = /^s[0-9a-z]{10}$/;

export const isStopId = (v: unknown): v is string => typeof v === "string" && ID_PATTERN.test(v);

/** "s" + 10 base-36 chars: ~51 bits, plenty for the stops of one trip. */
export const mintStopId = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return "s" + Array.from(bytes, b => (b % 36).toString(36)).join("");
};

const norm = (s: string | undefined) =>
  (s ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** The same place under a slightly different label ("Time Out Market" / "Time Out Market Lisboa"). */
const samePlace = (a: string | undefined, b: string | undefined): boolean => {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
};

/** Rebuild the itinerary with `fn` applied to every stop, in day/period order. */
const mapStops = (data: ItineraryData, fn: (stop: Stop) => Stop): ItineraryData => ({
  ...data,
  days: data.days.map(day => ({
    ...day,
    periods: (day.periods ?? []).map(p => ({
      ...p,
      activities: (p.activities ?? []).map(a => fn(a) as ItineraryActivity),
      dining: p.dining ? p.dining.map(d => fn(d) as DiningOption) : p.dining,
    })),
  })),
});

const stopsOf = (data: ItineraryData): Stop[] =>
  data.days.flatMap(day => (day.periods ?? []).flatMap(p => [...(p.activities ?? []), ...(p.dining ?? [])]));

/**
 * Give every stop an id, keeping the ones it already has. A repeated id (the
 * second copy of a duplicated stop) gets a fresh one, so ids stay unique.
 * `minted` is how many were added — 0 means `data` came back unchanged.
 */
export const ensureStopIds = (data: ItineraryData): { data: ItineraryData; minted: number } => {
  const seen = new Set<string>();
  let minted = 0;
  const next = mapStops(data, stop => {
    if (isStopId(stop.id) && !seen.has(stop.id)) {
      seen.add(stop.id);
      return stop;
    }
    let id = mintStopId();
    while (seen.has(id)) id = mintStopId();
    seen.add(id);
    minted++;
    return { ...stop, id };
  });
  return { data: minted ? next : data, minted };
};

/**
 * Carry ids from `previous` onto an edited itinerary. The edit model is asked
 * to keep ids, but it is a model: it drops some and could pin an old id on a
 * new place. So an id survives only when its stop is still the same place;
 * a stop without a trusted id takes the unused id of a same-named stop from
 * before; anything else is a new stop and gets a new id.
 */
export const regraftStopIds = (next: ItineraryData, previous: ItineraryData): ItineraryData => {
  const before = stopsOf(previous).filter(s => isStopId(s.id));
  if (before.length === 0) return next;
  const nameById = new Map(before.map(s => [s.id as string, s.name]));
  const used = new Set<string>();

  // Pass 1: ids the model kept on the same place.
  const kept = new Set<Stop>();
  for (const stop of stopsOf(next)) {
    if (isStopId(stop.id) && !used.has(stop.id) && samePlace(nameById.get(stop.id), stop.name)) {
      used.add(stop.id);
      kept.add(stop);
    }
  }

  // Pass 2: everything else matches by name, or is new.
  const grafted = mapStops(next, stop => {
    if (kept.has(stop)) return stop;
    const match = before.find(s => !used.has(s.id as string) && samePlace(s.name, stop.name));
    if (match) {
      used.add(match.id as string);
      return { ...stop, id: match.id };
    }
    const { id: _dropped, ...rest } = stop;
    return rest as Stop;
  });
  return ensureStopIds(grafted).data;
};
