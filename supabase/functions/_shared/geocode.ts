import type { CostTracker } from "./costs.ts";
import { type Coords, distanceKm } from "./distance.ts";
import type { CityDining } from "./research.ts";

// ============================================================================
// PINNING A DAY'S STOPS ON A MAP
//
// The day map needs a coordinate for every stop it draws. Two sources, cheapest
// first:
//   1. Restaurants the Places dining backbone already returned. That search
//      carries each place's location at no extra cost, so a meal assigned from
//      it is pinned for free.
//   2. One place lookup per remaining stop (see placesLocate). An activity is
//      searched by its `mapQuery` (the place it happens at; the prompt asks for one on
//      every activity, a wander getting its neighborhood), or by its own name
//      when the model left that out. Only pinning activities with a mapQuery
//      left half of real days off the map, which made the route useless.
//
// Only the primary meal of each period is paid for: alternatives are options,
// not stops, and the map does not draw them. They still get a free coordinate
// when the dining backbone knows them.
//
// Nothing here throws. A failed lookup is a missing pin, never a failed day.
// ============================================================================

export { type Coords, distanceKm };

type Json = Record<string, unknown>;

const norm = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim();

const isCoords = (v: unknown): v is Coords =>
  !!v && typeof v === "object" &&
  typeof (v as Coords).lat === "number" && Number.isFinite((v as Coords).lat) &&
  typeof (v as Coords).lng === "number" && Number.isFinite((v as Coords).lng);

/** Name → coordinate for every restaurant the dining backbone returned. */
export function knownPlaceCoords(dining: CityDining[] | undefined): Map<string, Coords> {
  const out = new Map<string, Coords>();
  for (const city of dining ?? []) {
    for (const places of Object.values(city.meals)) {
      for (const p of places) {
        if (p.coords && !out.has(norm(p.name))) out.set(norm(p.name), p.coords.placeId ? { ...p.coords, placeName: p.name } : p.coords);
      }
    }
  }
  return out;
}

// Google prices a search by the fields it returns. Asked for the id alone it is
// free, and the location then costs $5 per 1,000 by id, where one search
// returning both costs $32. The place's own name would cost $17 more, so it is
// left out: a stop's photo lookup reads it by id, only for the days opened.
// Both calls share one timeout.
async function placesLocate(
  query: string,
  apiKey: string,
  timeoutMs: number,
  // Called when the paid call is about to be made, to count its cost.
  onPaid?: () => void,
): Promise<Coords | null> {
  const signal = AbortSignal.timeout(timeoutMs);
  const read = async (response: Response, step: string): Promise<Json | null> => {
    if (response.ok) return await response.json();
    const body = await response.text().catch(() => "");
    console.error(`[geocode] ${step} ${response.status} for "${query}": ${body.slice(0, 200)}`);
    return null;
  };
  try {
    const found = await read(await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        // Any other field here makes every search a paid one.
        "X-Goog-FieldMask": "places.id",
      },
      body: JSON.stringify({ textQuery: query, pageSize: 1 }),
      signal,
    }), "search");
    const placeId = Array.isArray(found?.places) ? found.places[0]?.id : null;
    if (typeof placeId !== "string" || !placeId) return null;

    onPaid?.();
    const place = await read(await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, {
      headers: { "X-Goog-Api-Key": apiKey, "X-Goog-FieldMask": "location" },
      signal,
    }), "location");
    const at = place?.location as Json | undefined;
    const lat = at?.latitude;
    const lng = at?.longitude;
    if (typeof lat !== "number" || typeof lng !== "number") return null;
    return { lat, lng, placeId };
  } catch (error) {
    console.error(`[geocode] lookup failed for "${query}":`, error instanceof Error ? error.message : error);
    return null;
  }
}

// Places looked up by name (a city, a region, an airport), kept for the life
// of the isolate: the same departure city and destinations come up again and
// again, and a place does not move.
const placeCache = new Map<string, Promise<Coords | null>>();
const PLACE_CACHE_MAX = 500;

/** Where a named place is, or null when it can't be found. Never throws. */
export function locatePlace(
  query: string,
  apiKey: string,
  // Called for each paid call actually made (none when served from the cache), to count its cost.
  onPaid?: () => void,
  timeoutMs = 4000,
): Promise<Coords | null> {
  const key = norm(query);
  if (!key) return Promise.resolve(null);
  const cached = placeCache.get(key);
  if (cached) return cached;
  const lookup = placesLocate(query, apiKey, timeoutMs, onPaid);
  if (placeCache.size >= PLACE_CACHE_MAX) placeCache.delete(placeCache.keys().next().value!);
  placeCache.set(key, lookup);
  // A failed lookup is not remembered: the next request may find it.
  lookup.then(c => { if (!c) placeCache.delete(key); });
  return lookup;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// A text search for "Café Central, Porto" occasionally lands on the Café
// Central in another country. Generous enough for a road-trip day; a wrong
// match is almost always a different city, not 100km down the same road.
export const OUTLIER_KM = 150;

/** Drop pins that sit implausibly far from the rest of their day. */
export function dropOutliers(points: Coords[]): Set<Coords> {
  const bad = new Set<Coords>();
  if (points.length < 3) return bad;
  const center = { lat: median(points.map(p => p.lat)), lng: median(points.map(p => p.lng)) };
  for (const p of points) if (distanceKm(center, p) > OUTLIER_KM) bad.add(p);
  return bad;
}

type Target = { holder: Json; query: string; paid: boolean };

function collectTargets(day: Json, known: Map<string, Coords>): Target[] {
  const location = typeof day.location === "string" ? day.location : "";
  const withPlace = (q: string) =>
    location && !norm(q).includes(norm(location)) ? `${q}, ${location}` : q;
  const targets: Target[] = [];
  for (const period of (Array.isArray(day.periods) ? day.periods : []) as Json[]) {
    for (const act of (Array.isArray(period?.activities) ? period.activities : []) as Json[]) {
      if (!act || isCoords(act.coords)) continue;
      // The prompt asks for a mapQuery on every activity. When the model
      // leaves one out anyway, the activity's own name in the day's town is
      // the next best search: "Wander Alfama" lands in Alfama. A gap in the
      // route costs the traveler more than an approximate pin, and the
      // outlier pass below still drops a match in the wrong city.
      const q = typeof act.mapQuery === "string" && act.mapQuery.trim()
        ? act.mapQuery.trim()
        : typeof act.name === "string" ? act.name.trim() : "";
      if (q) targets.push({ holder: act, query: withPlace(q), paid: true });
    }
    const dining = (Array.isArray(period?.dining) ? period.dining : []) as Json[];
    dining.forEach((d, i) => {
      if (!d || isCoords(d.coords) || typeof d.name !== "string" || !d.name.trim()) return;
      const hit = known.get(norm(d.name));
      if (hit) { d.coords = hit; return; }
      // Only the stop the map draws is worth a paid lookup.
      const isStop = d.isPrimary !== false && i === dining.findIndex(x => x?.isPrimary !== false);
      if (isStop) targets.push({ holder: d, query: withPlace(d.name.trim()), paid: true });
    });
  }
  return targets;
}

export type GeocodeOptions = {
  apiKey: string | undefined;
  known?: Map<string, Coords>;
  costs?: CostTracker;
  /** Cost-row phase label. */
  phase?: string;
  /** Shared across calls in one request so a repeated place is paid for once. */
  cache?: Map<string, Promise<Coords | null>>;
  /** Absolute epoch-ms after which no new lookups start. */
  deadline?: number;
  concurrency?: number;
};

/**
 * Attach `coords` to the activities and primary meals of each day, in place.
 * Days without periods (locked, failed) are skipped. Never throws.
 */
export async function geocodeDays(days: Json[], opts: GeocodeOptions): Promise<void> {
  try {
    const known = opts.known ?? new Map();
    const perDay = days.map(day => (day && typeof day === "object" ? collectTargets(day, known) : []));
    const paid = perDay.flat().filter(t => t.paid);
    if (paid.length === 0 || !opts.apiKey) {
      if (paid.length && !opts.apiKey) console.warn("[geocode] GOOGLE_PLACES_API_KEY not configured — map pins only from dining data");
      return finish(days);
    }

    const cache = opts.cache ?? new Map<string, Promise<Coords | null>>();
    const deadline = opts.deadline ?? Date.now() + 10_000;
    const queue = [...paid];
    let requests = 0;
    let located = 0;
    let skipped = 0;
    const worker = async () => {
      for (let t = queue.shift(); t; t = queue.shift()) {
        const remaining = deadline - Date.now();
        if (remaining < 500) {
          skipped += 1 + queue.length;
          queue.length = 0;
          return;
        }
        const key = norm(t.query);
        let pending = cache.get(key);
        if (!pending) {
          requests++;
          pending = placesLocate(t.query, opts.apiKey!, Math.min(5_000, remaining), () => { located++; });
          cache.set(key, pending);
        }
        const found = await pending;
        if (found) t.holder.coords = found;
      }
    };
    await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 6, queue.length) }, worker));
    opts.costs?.addGooglePlaceLocations(opts.phase ?? "places_geocode", located);
    finish(days);
    const pinned = paid.filter(t => isCoords(t.holder.coords)).length;
    console.log(`[geocode] ${pinned}/${paid.length} paid stop(s) pinned with ${requests} request(s)` +
      (skipped ? `; ${skipped} skipped: out of time` : ""));
  } catch (error) {
    console.error("[geocode] unexpected failure — shipping days without new pins:", error);
  }
}

// Outlier pass, per day, over every coordinate the day now carries.
function finish(days: Json[]) {
  for (const day of days) {
    const holders: Json[] = [];
    for (const period of (Array.isArray(day?.periods) ? day.periods : []) as Json[]) {
      for (const a of (Array.isArray(period?.activities) ? period.activities : []) as Json[]) if (a && isCoords(a.coords)) holders.push(a);
      for (const d of (Array.isArray(period?.dining) ? period.dining : []) as Json[]) if (d && isCoords(d.coords)) holders.push(d);
    }
    const bad = dropOutliers(holders.map(h => h.coords as Coords));
    for (const h of holders) {
      if (bad.has(h.coords as Coords)) {
        console.warn(`[geocode] dropped outlier pin for "${String(h.name ?? "")}"`);
        delete h.coords;
      }
    }
  }
}

/** Strip coordinates (they are not the edit model's business) and remember them by name. */
export function takeCoords(days: Json[]): Map<string, Coords> {
  const out = new Map<string, Coords>();
  for (const day of days) {
    for (const period of (Array.isArray(day?.periods) ? day.periods : []) as Json[]) {
      for (const item of [
        ...((Array.isArray(period?.activities) ? period.activities : []) as Json[]),
        ...((Array.isArray(period?.dining) ? period.dining : []) as Json[]),
      ]) {
        if (!item) continue;
        if (isCoords(item.coords) && typeof item.name === "string") out.set(norm(item.name), item.coords);
        delete item.coords;
      }
    }
  }
  return out;
}

/** Re-attach remembered coordinates to items whose name survived the edit. */
export function restoreCoords(days: Json[], saved: Map<string, Coords>) {
  for (const day of days) {
    for (const period of (Array.isArray(day?.periods) ? day.periods : []) as Json[]) {
      for (const item of [
        ...((Array.isArray(period?.activities) ? period.activities : []) as Json[]),
        ...((Array.isArray(period?.dining) ? period.dining : []) as Json[]),
      ]) {
        if (!item || isCoords(item.coords) || typeof item.name !== "string") continue;
        const hit = saved.get(norm(item.name));
        if (hit) item.coords = hit;
      }
    }
  }
}
