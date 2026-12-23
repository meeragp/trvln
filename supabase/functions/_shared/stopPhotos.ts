import type { CostTracker } from "./costs.ts";
import { JUDGED_PER_PLACE, pickBestPhotos, type PhotoGroup } from "./photoJudge.ts";
import { namesMatch, rankPhotos, toPlacePhoto, type PlacePhoto } from "./placePhotos.ts";

// A photo for each stop of one day. A stop on the map already carries its
// Google place id, so its photos are read by id, with no search. The place's
// name must match the stop's: the map lookup takes Google's top answer, and
// a pin slightly off is harmless where a photo of somewhere else is not.

export type StopInput = {
  placeId: string;
  /** What the stop is, for the photo editor ("Dinner: Desert Bistro"). */
  label: string;
  /** What the place may be called: the stop's name, and its map search. */
  names: string[];
  /** What Google calls the place, when the map lookup kept it. Without it
   *  the name has to be paid for. */
  placeName?: string;
};

/** Photos by place id; null means the place was looked at and has none worth
 *  showing. A place left out could not be looked up, and can be asked again. */
export type StopPhotos = Record<string, PlacePhoto | null>;

type Json = Record<string, unknown>;

async function placeDetails(placeId: string, apiKey: string, withName: boolean): Promise<Json | null | undefined> {
  try {
    const response = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, {
      headers: { "X-Goog-Api-Key": apiKey, "X-Goog-FieldMask": withName ? "id,displayName,photos" : "id,photos" },
      signal: AbortSignal.timeout(5_000),
    });
    // Google retires place ids; that one will never have a photo.
    if (response.status === 404) { await response.body?.cancel(); return null; }
    if (!response.ok) {
      console.error(`[photos] details ${response.status}: ${(await response.text()).slice(0, 200)}`);
      return undefined;
    }
    return await response.json();
  } catch (error) {
    console.error("[photos] details failed:", error instanceof Error ? error.message : error);
    return undefined;
  }
}

export async function findStopPhotos(
  stops: StopInput[],
  opts: {
    placesKey: string | undefined; geminiKey: string | undefined; costs?: CostTracker;
    /** Photos already on the page (the day's, the highlights'). */
    avoid?: string[];
  },
): Promise<StopPhotos | null> {
  const { placesKey, costs } = opts;
  if (!placesKey) return null;
  const unique = [...new Map(stops.map(s => [s.placeId, s])).values()];
  const avoid = new Set(opts.avoid ?? []);
  costs?.addGooglePlaceDetails("stop_photos_details", unique.filter(s => !s.placeName).length);
  const places = await Promise.all(unique.map(s => placeDetails(s.placeId, placesKey, !s.placeName)));

  const out: StopPhotos = {};
  const groups: (PhotoGroup & { placeId: string })[] = [];
  unique.forEach((stop, i) => {
    const place = places[i];
    if (place === undefined) return;
    const name = stop.placeName ?? (place?.displayName as Json | undefined)?.text;
    const right = !!place && typeof name === "string" && stop.names.some(n => namesMatch(n, name));
    const photos = right
      ? rankPhotos(place.photos)
        .map(p => toPlacePhoto({ ...place, id: stop.placeId }, p))
        .filter((p): p is PlacePhoto => !!p && !avoid.has(p.name))
        .slice(0, JUDGED_PER_PLACE)
      : [];
    if (photos.length) groups.push({ placeId: stop.placeId, label: stop.label, photos });
    else out[stop.placeId] = null;
  });

  const judged = await pickBestPhotos(groups, { ...opts, phase: "stop_photos_judge" });
  // Not judged: leave them out, to be asked about again, rather than show
  // photos nobody has looked at.
  groups.forEach((g, i) => {
    const best = judged[i];
    if (best) out[g.placeId] = best[0] ?? null;
  });
  return out;
}
