import type { CostTracker } from "./costs.ts";

// ============================================================================
// A PHOTO OF THE PLACE A MOMENT HAPPENS AT
//
// The trip chooser shows each trip's signature moments, and each day, as a
// photo. A photo of the wrong place is worse than none: the traveler is
// choosing between trips by what they will see. So a photo is only taken from
// a Places match that is plainly the place asked for:
//
//   - the search is a Places Text Search for one findable place ("Laguna
//     Miscanti, Antofagasta, Chile"), biased toward the trip;
//   - a business is never the answer: a search for a sight in a tourist town
//     often lands first on a tour agency, hostel or restaurant named after it,
//     whose photos are of a shopfront or a bed;
//   - a place far from everywhere the trip goes is never the answer, whatever
//     its name: lakes and valleys share names across continents;
//   - the place's name must share a real word with the query, so a search
//     that found nothing better than something nearby shows no photo. The one
//     exception is Google's top answer when it is itself a sight (a landmark,
//     natural feature, park, ruin...): the same site often goes by another
//     language's name ("Train cemetery" is "Cementerio de Trenes");
//   - of the place's photos, the large landscape ones come first, so a wide
//     tile is filled without blur or cropping a portrait shot to a sliver;
//     photoJudge.ts then picks the best-looking of them.
//
// The photo itself is served by the place-photo function, which needs only the
// photo's resource name stored here. Google's terms ask that each photo's
// author be credited where it is shown, so their attribution is kept with it.
//
// Nothing here throws: a failed lookup is a trip shown without that photo.
// ============================================================================

export type PhotoAttribution = { displayName: string; uri?: string };

export type PlacePhoto = {
  /** "places/{placeId}/photos/{photoId}": what the place-photo function serves. */
  name: string;
  placeId: string;
  width?: number;
  height?: number;
  attributions: PhotoAttribution[];
};

export type Coords = { lat: number; lng: number };

type Json = Record<string, unknown>;

// Places' own types for somewhere that sells a service rather than being the
// sight. Any of them on a result rules it out.
const BUSINESS_TYPES = new Set([
  "travel_agency", "tour_agency", "tourist_information_center",
  "lodging", "hotel", "hostel", "motel", "bed_and_breakfast", "resort_hotel", "inn",
  "guest_house", "cottage", "farmstay", "extended_stay_hotel", "budget_japanese_inn",
  "restaurant", "cafe", "bar", "food", "meal_takeaway", "meal_delivery", "bakery", "coffee_shop",
  "store", "shopping_mall", "clothing_store", "gift_shop", "souvenir_store", "grocery_store", "supermarket",
  "car_rental", "real_estate_agency", "insurance_agency", "bank", "atm",
  "airport", "bus_station", "train_station", "transit_station", "taxi_stand", "gas_station",
  "parking", "corporate_office", "school", "hospital",
]);

// Places' types for a sight: the top answer of this kind is trusted even when
// it goes by another name than the one searched for.
const SIGHT_TYPES = new Set([
  "tourist_attraction", "natural_feature", "park", "national_park", "state_park", "hiking_area",
  "historical_landmark", "historical_place", "cultural_landmark", "monument", "archaeological_site",
  "museum", "church", "place_of_worship", "beach", "observation_deck", "scenic_point", "plaza",
  "garden", "botanical_garden", "lake", "mountain_peak", "volcano", "island", "waterfall", "hot_spring",
]);

const isSight = (place: Json): boolean => {
  const types = Array.isArray(place.types) ? place.types : [];
  const primary = typeof place.primaryType === "string" ? [place.primaryType] : [];
  return [...types, ...primary].some(t => typeof t === "string" && SIGHT_TYPES.has(t));
};

// Words that say nothing about which place a name is.
const FILLER = new Set([
  "the", "of", "and", "at", "in", "on", "to",
  "de", "del", "la", "las", "el", "los", "da", "do", "dos", "das", "di", "du", "des", "le", "les", "y", "e",
  "national", "park", "parque", "nacional", "reserve", "reserva", "tour", "tours", "trip",
  "city", "town", "old", "viewpoint", "mirador",
]);

// Words for what kind of place it is, or how many. Sharing only one of these
// ("Laguna Azul" and "Laguna Miscanti") does not make two names one place.
const KIND = new Set([
  "laguna", "lagunas", "lagoon", "lagoons", "lago", "lagos", "lake", "lakes",
  "mount", "mountain", "mountains", "monte", "montana", "cerro", "nevado", "volcan", "volcano",
  "valle", "valley", "canyon", "canon", "rio", "river", "glacier", "glaciar",
  "playa", "beach", "isla", "island", "islands", "cascada", "waterfall", "waterfalls", "falls",
  "trail", "trek", "hike", "circuit", "loop", "route", "ruta",
  "two", "three", "four", "five", "six", "seven", "dos", "tres", "cuatro", "cinco", "seis", "siete",
]);

const fold = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

const words = (s: string): string[] =>
  fold(s).split(/[^a-z0-9]+/).filter(w => w.length >= 3 && !FILLER.has(w));

/** The part of a query that names the place: "Laguna Miscanti" of
 *  "Laguna Miscanti, Antofagasta, Chile". */
const placePart = (query: string) => query.split(",")[0];

/** True when the result's name shares a real word with the place asked for:
 *  one that names it, unless all it has are words for its kind ("Four
 *  Lagunas"). */
export function namesMatch(query: string, displayName: string): boolean {
  const all = words(placePart(query));
  const naming = all.filter(w => !KIND.has(w));
  const asked = new Set(naming.length ? naming : all);
  if (asked.size === 0) return false;
  return words(displayName).some(w => asked.has(w));
}

// A business by what it mainly is. A sight whose main type is a sight keeps
// it even when Google also files it under a business it holds — a park with
// a ticket office and car park (Valle de la Luna is a tourist information
// centre and parking too). Without a sight as its main type, any business
// type counts.
const isBusiness = (place: Json): boolean => {
  const primary = typeof place.primaryType === "string" ? place.primaryType : null;
  if (primary && BUSINESS_TYPES.has(primary)) return true;
  if (primary && SIGHT_TYPES.has(primary)) return false;
  const types = Array.isArray(place.types) ? place.types : [];
  return types.some(t => typeof t === "string" && BUSINESS_TYPES.has(t));
};

const displayNameOf = (place: Json): string => {
  const d = place.displayName;
  if (typeof d === "string") return d;
  if (d && typeof d === "object" && typeof (d as Json).text === "string") return (d as Json).text as string;
  return "";
};

// Farther than this from every place the trip goes, a result is another place
// of the same name. Wide enough for a day trip and for stops pinned loosely.
const MAX_KM_AWAY = 250;

function kmBetween(a: Coords, b: Coords): number {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  return 12_742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** True when the place is known to be far from all of the trip's points. */
function isFarAway(place: Json, tripPoints: Coords[] | undefined): boolean {
  const at = place.location as Json | undefined;
  if (!tripPoints?.length || typeof at?.latitude !== "number" || typeof at?.longitude !== "number") return false;
  const here = { lat: at.latitude, lng: at.longitude };
  return tripPoints.every(p => kmBetween(p, here) > MAX_KM_AWAY);
}

/** Why a search result would or would not be used: "ok", or the reason it is
 *  passed over. */
export function placeVerdict(p: unknown, i: number, query: string, trustTopSight = true, tripPoints?: Coords[]): string {
  if (!p || typeof p !== "object") return "not a place";
  const place = p as Json;
  if (typeof place.id !== "string") return "no id";
  if (!Array.isArray(place.photos) || place.photos.length === 0) return "no photos";
  if (isBusiness(place)) return "a business";
  if (isFarAway(place, tripPoints)) return "far from the trip";
  if (!namesMatch(query, displayNameOf(place)) && !(trustTopSight && i === 0 && isSight(place))) {
    return i === 0 && trustTopSight ? "name does not match, and not a sight" : "name does not match";
  }
  return "ok";
}

/** The first result that is the sight itself and has photos, or null.
 *  Google's top answer is trusted under another name only when it is a sight
 *  and `trustTopSight` holds: not in a search limited to attractions, whose
 *  top answer is always one, so it says nothing. */
export function pickPlace(places: unknown, query: string, trustTopSight = true, tripPoints?: Coords[]): Json | null {
  if (!Array.isArray(places)) return null;
  for (const [i, p] of places.entries()) {
    if (placeVerdict(p, i, query, trustTopSight, tripPoints) === "ok") return p as Json;
  }
  return null;
}

/** What one search found and what became of each result, for debugging. */
export interface PlaceSearchTrace {
  query: string;
  status: number | "error";
  candidates: { name: string; primaryType: string | null; types: string[]; photos: number; verdict: string }[];
  picked: string | null;
}

const traceOf = (query: string, status: number, places: unknown, picked: Json | null, trustTopSight: boolean, tripPoints?: Coords[]): PlaceSearchTrace => ({
  query,
  status,
  candidates: (Array.isArray(places) ? places : []).map((p, i) => {
    const place = (p && typeof p === "object" ? p : {}) as Json;
    return {
      name: displayNameOf(place),
      primaryType: typeof place.primaryType === "string" ? place.primaryType : null,
      types: Array.isArray(place.types) ? place.types.filter((t): t is string => typeof t === "string") : [],
      photos: Array.isArray(place.photos) ? place.photos.length : 0,
      verdict: placeVerdict(p, i, query, trustTopSight, tripPoints),
    };
  }),
  picked: picked ? displayNameOf(picked) : null,
});

/** Of a place's photos (in Google's order), the first large landscape one,
 *  else the first landscape one, else the first. */
export function pickPhoto(photos: unknown): Json | null {
  return rankPhotos(photos)[0] ?? null;
}

/** The photo picked earlier, found among the place's photos under its new
 *  name by its size and author; null when it is gone. */
export function samePhoto(photos: unknown, was: { width: number; height: number; by: string }): Json | null {
  if (!Array.isArray(photos) || !was.width || !was.height || !was.by) return null;
  return photos.find((p): p is Json => {
    if (!p || typeof p !== "object" || typeof (p as Json).name !== "string") return false;
    const { widthPx, heightPx, authorAttributions } = p as Json;
    const author = Array.isArray(authorAttributions) ? (authorAttributions[0] as Json | undefined)?.displayName : null;
    return widthPx === was.width && heightPx === was.height &&
      typeof author === "string" && author.slice(0, 120) === was.by;
  }) ?? null;
}

/** A place's photos, large landscape ones first, then other landscape ones,
 *  then the rest, each group in Google's order. A panorama counts as the
 *  rest: cropped to a tile, it is a sliver of itself. */
export function rankPhotos(photos: unknown): Json[] {
  if (!Array.isArray(photos)) return [];
  const usable = photos.filter((p): p is Json =>
    !!p && typeof p === "object" && typeof (p as Json).name === "string").slice(0, 10);
  const tier = (p: Json) => {
    const { widthPx: w, heightPx: h } = p;
    if (typeof w !== "number" || typeof h !== "number" || w < h * 1.2 || w > h * 2.4) return 2;
    return w >= 1200 ? 0 : 1;
  };
  return [0, 1, 2].flatMap(t => usable.filter(p => tier(p) === t));
}

/**
 * One photo for each slot (a moment or day, by the query it was searched as),
 * in order, never the same photo twice while the place has another: two
 * moments at one place get two different photos of it. Slots without a query
 * or a photo get null.
 */
export function assignPhotos(slots: (string | null)[], sets: Map<string, PlacePhoto[]>): (PlacePhoto | null)[] {
  const used = new Set<string>();
  return slots.map(q => {
    const choices = q ? sets.get(q.trim()) ?? [] : [];
    const photo = choices.find(p => !used.has(p.name)) ?? choices[0] ?? null;
    if (photo) used.add(photo.name);
    return photo;
  });
}

export function toPlacePhoto(place: Json, photo: Json): PlacePhoto | null {
  const name = photo.name as string;
  if (!PHOTO_NAME.test(name) || typeof place.id !== "string") return null;
  const attributions = (Array.isArray(photo.authorAttributions) ? photo.authorAttributions : [])
    .filter((a): a is Json => !!a && typeof a === "object" && typeof (a as Json).displayName === "string")
    .map(a => ({
      displayName: (a.displayName as string).slice(0, 120),
      ...(typeof a.uri === "string" && /^https:\/\//.test(a.uri) ? { uri: a.uri } : {}),
    }));
  return {
    name,
    placeId: place.id,
    ...(typeof photo.widthPx === "number" ? { width: photo.widthPx } : {}),
    ...(typeof photo.heightPx === "number" ? { height: photo.heightPx } : {}),
    attributions,
  };
}

/** A Places photo resource name, and nothing else (the place-photo function
 *  serves only these). */
export const PHOTO_NAME = /^places\/[A-Za-z0-9_-]{1,300}\/photos\/[A-Za-z0-9_-]{1,800}$/;

// When a search finds nothing usable, it is searched once more for tourist
// attractions only: a vague search can find just a road or town of the same
// name ("Valle de la Luna, Antofagasta" found only a road called that).
const RETRY_TYPE = "tourist_attraction";

/** One Text Search, optionally limited to one type: the place it is plainly
 *  about (or null), and whether any result bore the searched name;
 *  undefined when the search itself failed. */
async function searchPlace(
  query: string,
  apiKey: string,
  opts: {
    timeoutMs: number; near?: Coords; tripPoints?: Coords[]; includedType?: string; trustTopSight: boolean;
    trace?: (t: PlaceSearchTrace) => void;
  },
): Promise<{ place: Json | null; named: boolean } | undefined> {
  const label = opts.includedType ? `${query} [${opts.includedType} only]` : query;
  try {
    const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": "places.id,places.displayName,places.types,places.primaryType,places.location,places.photos",
      },
      body: JSON.stringify({
        textQuery: query,
        pageSize: 5,
        ...(opts.includedType ? { includedType: opts.includedType, strictTypeFiltering: true } : {}),
        ...(opts.near
          ? { locationBias: { circle: { center: { latitude: opts.near.lat, longitude: opts.near.lng }, radius: 50_000 } } }
          : {}),
      }),
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      console.error(`[photos] ${response.status} for "${label}": ${body.slice(0, 200)}`);
      opts.trace?.({ query: label, status: response.status, candidates: [], picked: null });
      return undefined;
    }
    const data = await response.json();
    const place = pickPlace(data?.places, query, opts.trustTopSight, opts.tripPoints);
    opts.trace?.(traceOf(label, response.status, data?.places, place, opts.trustTopSight, opts.tripPoints));
    if (!place) console.log(`[photos] no plain match for "${label}"`);
    const named = Array.isArray(data?.places) &&
      data.places.some((p: unknown) => !!p && typeof p === "object" && namesMatch(query, displayNameOf(p as Json)));
    return { place, named };
  } catch (error) {
    console.error(`[photos] lookup failed for "${label}":`, error instanceof Error ? error.message : error);
    opts.trace?.({ query: label, status: "error", candidates: [], picked: null });
    return undefined;
  }
}

/** Photos of the place a search is plainly about (best first; none when no
 *  place fits). Searches again for tourist attractions only when the first
 *  search finds nothing usable. */
export async function findPlacePhoto(
  query: string,
  apiKey: string,
  opts: {
    timeoutMs: number; near?: Coords; tripPoints?: Coords[]; trace?: (t: PlaceSearchTrace) => void;
    // Called once for each Text Search made, for its cost.
    onSearch?: () => void;
  },
): Promise<PlacePhoto[]> {
  opts.onSearch?.();
  const first = await searchPlace(query, apiKey, { ...opts, trustTopSight: true });
  let place = first?.place;
  if (first && !place) {
    // Every answer of the attractions-only search is a sight, so its top one
    // is trusted under another name only when the first search showed the
    // name is a real place (a road or town called "Valle de la Luna", whose
    // park Google names "Valley of the Moon"); never for a dinner or a show.
    opts.onSearch?.();
    place = (await searchPlace(query, apiKey, { ...opts, includedType: RETRY_TYPE, trustTopSight: first.named }))?.place;
  }
  if (!place) return [];
  return rankPhotos(place.photos).slice(0, 4)
    .map(photo => toPlacePhoto(place!, photo))
    .filter((p): p is PlacePhoto => !!p);
}

/**
 * Look up photos for each query, in parallel, within a deadline. Repeated
 * queries are searched once. Returns a map from query to its place's photos,
 * best first (empty when no place fits).
 */
export async function findPlacePhotoSets(
  queries: string[],
  opts: {
    apiKey: string | undefined; near?: Coords; deadline: number; concurrency?: number; costs?: CostTracker; phase?: string;
    // Where to look for a query, when better known than `near`.
    nearFor?: ReadonlyMap<string, Coords>;
    // Where the trip goes: a place far from all of it is not the one meant.
    // Only asked of queries in `nearFor`. The others may be for a day whose
    // whereabouts are unknown (a locked one), far from the days that are.
    tripPoints?: Coords[];
    // Called with what each search found, when debugging.
    trace?: (t: PlaceSearchTrace) => void;
  },
): Promise<Map<string, PlacePhoto[]>> {
  const out = new Map<string, PlacePhoto[]>();
  const unique = [...new Set(queries.map(q => q.trim()).filter(Boolean))];
  if (!opts.apiKey || unique.length === 0) {
    if (unique.length && !opts.apiKey) console.warn("[photos] GOOGLE_PLACES_API_KEY not configured — no photos");
    return out;
  }
  const queue = [...unique];
  let requests = 0;
  const worker = async () => {
    for (let q = queue.shift(); q; q = queue.shift()) {
      const remaining = opts.deadline - Date.now();
      if (remaining < 500) return;
      out.set(q, await findPlacePhoto(q, opts.apiKey!, {
        timeoutMs: Math.min(5_000, remaining),
        near: opts.nearFor?.get(q) ?? opts.near,
        tripPoints: opts.nearFor?.has(q) ? opts.tripPoints : undefined,
        trace: opts.trace,
        onSearch: () => requests++,
      }));
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 8, queue.length) }, worker));
  opts.costs?.addGooglePlaces(opts.phase ?? "trip_photos", requests);
  return out;
}

/** The best photo for each query (or null): findPlacePhotoSets' first. */
export async function findPlacePhotos(
  queries: string[],
  opts: Parameters<typeof findPlacePhotoSets>[1],
): Promise<Map<string, PlacePhoto | null>> {
  const sets = await findPlacePhotoSets(queries, opts);
  return new Map([...sets].map(([q, photos]) => [q, photos[0] ?? null]));
}
