import type { GeoPoint, ItineraryData, ItineraryDay } from "@/types/itinerary";

// One day as a route: the order the traveler visits its stops, shared by the
// day list (the numbers on the cards) and the day map (the numbers on the
// pins) so the two can never disagree.
//
// Within a period the meal is placed by its hour, the same convention the
// generation prompt routes by: breakfast and lunch open their periods, dinner
// closes the evening. Only a period's primary meal is a stop; alternatives
// are options, not places the traveler also goes.

export type StopKind = "activity" | "dining";

export interface DayStop {
  /** Same key the itinerary view uses for the item's feedback state. */
  key: string;
  /** 1-based visit order across the whole day. */
  number: number;
  periodIdx: number;
  periodLabel: string;
  kind: StopKind;
  /** Index into the period's activities or dining array. */
  itemIdx: number;
  name: string;
  coords?: GeoPoint;
}

export const activityKey = (d: number, p: number, a: number) => `d${d}-p${p}-a${a}`;
export const diningKey = (d: number, p: number, i: number) => `d${d}-p${p}-dine${i}`;

const MEAL_FIRST = new Set(["morning", "afternoon"]);
export const mealComesFirst = (periodLabel: string) => MEAL_FIRST.has(periodLabel.toLowerCase());

/** The colour family a stop is drawn in, on its card badge and its map pin. */
export const periodTone = (label: string): "morning" | "afternoon" | "evening" => {
  const l = label.toLowerCase();
  return l === "morning" ? "morning" : l === "afternoon" ? "afternoon" : "evening";
};

/** Index of the period's primary meal, or -1 when it has none. */
export const primaryDiningIdx = (dining: { isPrimary?: boolean }[] | null | undefined): number =>
  (dining ?? []).findIndex(d => d.isPrimary !== false);

/**
 * The meal the traveler goes to: the main pick, or, when it is skipped
 * (closed at that hour), the first alternative that is not. -1 for none.
 */
export function mainDiningIdx(
  dining: { isPrimary?: boolean }[] | null | undefined,
  skipped: (i: number) => boolean = () => false,
): number {
  const list = dining ?? [];
  const primary = list.findIndex((d, i) => d.isPrimary !== false && !skipped(i));
  if (primary >= 0) return primary;
  // Only stand in for a main pick that is there but skipped.
  return primaryDiningIdx(list) >= 0 ? list.findIndex((_, i) => !skipped(i)) : -1;
}

/**
 * @param skip Keys of stops not to suggest (closed when they are planned):
 *   they get no number and no pin, and a skipped meal's alternative stands in.
 * @param replaced Keys of items the traveler swapped for something else in
 *   this session. Their name still shows, but their old coordinates belong to
 *   the place that was replaced, so they lose their pin.
 * @param names Display-name overrides, keyed like `replaced`.
 */
export function buildDayStops(
  day: ItineraryDay,
  dayIdx: number,
  opts: { replaced?: ReadonlySet<string>; names?: Readonly<Record<string, string | undefined>>; skip?: ReadonlySet<string> } = {},
): DayStop[] {
  const stops: Omit<DayStop, "number">[] = [];
  day.periods.forEach((period, p) => {
    const acts = (period.activities ?? []).flatMap((a, i): Omit<DayStop, "number">[] => {
      const key = activityKey(dayIdx, p, i);
      if (opts.skip?.has(key)) return [];
      return [{
        key, periodIdx: p, periodLabel: period.label, kind: "activity", itemIdx: i,
        name: opts.names?.[key] ?? a.name,
        coords: opts.replaced?.has(key) ? undefined : a.coords,
      }];
    });
    const mealIdx = mainDiningIdx(period.dining, i => !!opts.skip?.has(diningKey(dayIdx, p, i)));
    const meal: Omit<DayStop, "number">[] = [];
    if (mealIdx >= 0) {
      const d = period.dining![mealIdx];
      const key = diningKey(dayIdx, p, mealIdx);
      meal.push({
        key, periodIdx: p, periodLabel: period.label, kind: "dining", itemIdx: mealIdx,
        name: opts.names?.[key] ?? d.name,
        coords: opts.replaced?.has(key) ? undefined : d.coords,
      });
    }
    stops.push(...(mealComesFirst(period.label) ? [...meal, ...acts] : [...acts, ...meal]));
  });
  return stops.map((s, i) => ({ ...s, number: i + 1 }));
}

/**
 * The parts of the day's route that can honestly be drawn: runs of
 * consecutive stops that are all pinned. A stop without a pin breaks the
 * line, because joining its neighbours would draw a leg nobody walks
 * (1 → 4 straight past 2 and 3). Runs of a single stop have no line.
 */
export function routeSegments(stops: DayStop[]): GeoPoint[][] {
  const segments: GeoPoint[][] = [];
  let run: GeoPoint[] = [];
  for (const stop of stops) {
    if (stop.coords) {
      run.push(stop.coords);
    } else {
      if (run.length > 1) segments.push(run);
      run = [];
    }
  }
  if (run.length > 1) segments.push(run);
  return segments;
}

const toRad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance. Streets are longer; see `describeLeg`. */
export function distanceKm(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Streets wind: a straight line under-reads a city walk by roughly a quarter
// to a third. Applied only to the walking-time estimate, which is the number a
// traveler plans by; the distance itself is shown as the honest straight line.
const STREET_FACTOR = 1.3;
const WALK_KMH = 4.8;
/** Beyond this, a leg is not presented as a walk. */
export const WALK_LIMIT_KM = 2;

const MILE_LOCALES = /^en-(US|LR)\b|^my\b/i;
const usesMiles = () =>
  typeof navigator !== "undefined" && MILE_LOCALES.test(navigator.language ?? "");

export interface Leg {
  km: number;
  /** Walking time along streets, whether or not the leg is a walk. */
  minutes: number;
  label: string;
  walkable: boolean;
  directionsUrl: string;
}

export function formatDistance(km: number, miles = usesMiles()): string {
  if (miles) {
    const mi = km * 0.621371;
    if (mi < 0.1) return `${Math.max(50, Math.round((km * 3280.84) / 50) * 50)} ft`;
    return `${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi`;
  }
  if (km < 1) return `${Math.max(50, Math.round((km * 1000) / 50) * 50)} m`;
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}

/** Google Maps directions between two stops: free, no API key, and it handles walking and transit itself. */
export function directionsUrl(from: GeoPoint, to: GeoPoint, walking: boolean): string {
  const params = new URLSearchParams({
    api: "1",
    origin: `${from.lat},${from.lng}`,
    destination: `${to.lat},${to.lng}`,
  });
  if (from.placeId) params.set("origin_place_id", from.placeId);
  if (to.placeId) params.set("destination_place_id", to.placeId);
  if (walking) params.set("travelmode", "walking");
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

export function describeLeg(from: GeoPoint, to: GeoPoint, miles?: boolean): Leg {
  const km = distanceKm(from, to);
  const walkable = km <= WALK_LIMIT_KM;
  const distance = formatDistance(km, miles);
  const minutes = Math.max(1, Math.round(((km * STREET_FACTOR) / WALK_KMH) * 60));
  return {
    km,
    minutes,
    walkable,
    label: walkable ? `${distance} · ~${minutes} min walk` : distance,
    directionsUrl: directionsUrl(from, to, walkable),
  };
}

const norm = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Fill in missing coordinates on `next` from same-named stops in `previous`.
 * The edit function does this server-side; this covers a response whose JSON
 * only parsed after the client's truncation repair.
 */
export function regraftCoords(next: ItineraryData, previous: ItineraryData): ItineraryData {
  const known = new Map<string, GeoPoint>();
  for (const day of previous.days) {
    for (const p of day.periods ?? []) {
      for (const item of [...(p.activities ?? []), ...(p.dining ?? [])]) {
        if (item.coords && item.name) known.set(norm(item.name), item.coords);
      }
    }
  }
  if (known.size === 0) return next;
  return {
    ...next,
    days: next.days.map(day => ({
      ...day,
      periods: (day.periods ?? []).map(p => ({
        ...p,
        activities: (p.activities ?? []).map(a =>
          a.coords || !a.name || !known.has(norm(a.name)) ? a : { ...a, coords: known.get(norm(a.name)) }),
        dining: p.dining?.map(d =>
          d.coords || !d.name || !known.has(norm(d.name)) ? d : { ...d, coords: known.get(norm(d.name)) }) ?? p.dining,
      })),
    })),
  };
}

// ── Framing the day map ────────────────────────────────────────────────────
// A day in the city plus one far stop (the airport, a trailhead out of town)
// would zoom the map out until the city is a smudge. The map frames the
// cluster and points at the far stop from the edge instead.

/** A stop this far from the cluster's middle, and well past its spread, is "far". */
export const FAR_STOP_MIN_KM = 5;
const FAR_STOP_SPREAD = 4;
/** Pins closer than this are one place. */
export const SAME_PLACE_KM = 0.3;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Split pinned stops into the cluster the day happens in and the far stops
 * outside it. With fewer than three pins there is no cluster to speak of, so
 * every pin is in it.
 */
export function splitFarStops<T extends { coords?: GeoPoint }>(stops: T[]): { near: T[]; far: T[]; center?: GeoPoint } {
  const pinned = stops.filter(s => s.coords);
  // Each place counts once: the bus to the airport and the flight from it
  // are one place, and counted twice they would pass for part of the cluster.
  const places: GeoPoint[] = [];
  for (const s of pinned) if (!places.some(p => distanceKm(p, s.coords!) < SAME_PLACE_KM)) places.push(s.coords!);
  if (places.length < 3) return { near: pinned, far: [] };
  const center = {
    lat: median(places.map(p => p.lat)),
    lng: median(places.map(p => p.lng)),
  };
  const limit = Math.max(FAR_STOP_MIN_KM, FAR_STOP_SPREAD * median(places.map(p => distanceKm(center, p))));
  const dist = pinned.map(s => distanceKm(center, s.coords!));
  const near = pinned.filter((_, i) => dist[i] <= limit);
  // A "cluster" of one is not a day in one place; show everything.
  if (near.length < 2) return { near: pinned, far: [], center };
  return { near, far: pinned.filter((_, i) => dist[i] > limit), center };
}

export interface EdgeAnchor {
  /** The point is inside the frame (less the padding): no arrow needed. */
  inView: boolean;
  x: number;
  y: number;
  /** Direction from the frame's middle to the point, in degrees (0 = east, 90 = south). */
  angle: number;
}

/**
 * Where on the edge of a `width` × `height` frame an arrow toward `point`
 * (in the frame's pixel coordinates) sits: on the line from the frame's
 * middle to the point, `pad` pixels in from the edge.
 */
export function edgeAnchor(width: number, height: number, point: { x: number; y: number }, pad: number): EdgeAnchor {
  const cx = width / 2;
  const cy = height / 2;
  const dx = point.x - cx;
  const dy = point.y - cy;
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const inView = point.x >= pad && point.x <= width - pad && point.y >= pad && point.y <= height - pad;
  if (inView) return { inView, x: point.x, y: point.y, angle };
  const tx = dx === 0 ? Infinity : (cx - pad) / Math.abs(dx);
  const ty = dy === 0 ? Infinity : (cy - pad) / Math.abs(dy);
  const t = Math.min(tx, ty);
  return { inView, x: cx + dx * t, y: cy + dy * t, angle };
}
