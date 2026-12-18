// Photos for trips in Your trips that have none saved: trips made before
// option covers existed, or never opened since. One is looked up from the
// trip's first option and place (supabase/functions/trip-covers) and kept in
// this browser, so the list asks about each trip once, not on every visit.
// Opening a trip finds and saves its own cover with the trip.

import { coverKey, fetchTripCovers, type CoverOption } from "@/lib/tripPictures";
import type { TripSummary } from "@/lib/tripLibrary";
import type { PlacePhoto } from "@/types/itinerary";

const STORAGE_KEY = "trvln:list-covers:v1";
// trip-covers takes at most this many options a request.
const BATCH = 6;

type Cached = Record<string, { for: string; photo: PlacePhoto }>;

/** What a list cover is found from; a renamed trip or option is looked up again. */
export const listCoverKey = (trip: TripSummary): string =>
  JSON.stringify([trip.place, coverKey({ name: trip.themes[0]?.name ?? "", tagline: trip.themes[0]?.tagline })]);

export function readListCovers(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): Cached {
  try {
    const parsed = JSON.parse(storage?.getItem(STORAGE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed as Cached : {};
  } catch {
    return {};
  }
}

function writeListCovers(cached: Cached, storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage) {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(cached));
  } catch { /* full or unavailable: looked up again next visit */ }
}

/** A cached photo for a trip, if it was found for the trip as it is now. */
export function cachedListCover(cached: Cached, trip: TripSummary): PlacePhoto | null {
  const hit = cached[trip.id];
  return hit && hit.for === listCoverKey(trip) ? hit.photo : null;
}

/** The option to ask trip-covers about for a trip without a photo, or null. */
export function listCoverOption(trip: TripSummary): CoverOption | null {
  const place = trip.place.trim();
  if (!place) return null;
  const theme = trip.themes[0];
  return {
    id: trip.id,
    name: (theme?.name || place).slice(0, 200),
    ...(theme?.tagline ? { tagline: theme.tagline.slice(0, 400) } : {}),
    place: place.slice(0, 200),
    ...(trip.when?.trim() ? { when: trip.when.trim().slice(0, 80) } : {}),
  };
}

/**
 * Look up photos for the given trips, in batches, calling `onFound` as each
 * batch lands. Found photos are kept in this browser; misses are not, so
 * they are tried again on a later visit.
 */
export async function lookUpListCovers(
  trips: TripSummary[],
  headers: Record<string, string>,
  onFound: (photos: Map<string, PlacePhoto>) => void,
): Promise<void> {
  const options = trips.map(listCoverOption).filter((o): o is CoverOption => !!o);
  const byId = new Map(trips.map(t => [t.id, t]));
  for (let i = 0; i < options.length; i += BATCH) {
    const found = await fetchTripCovers(options.slice(i, i + BATCH), headers);
    if (!found) continue;
    const photos = new Map<string, PlacePhoto>();
    for (const [id, photo] of found) if (photo) photos.set(id, photo);
    if (photos.size === 0) continue;
    const cached = readListCovers();
    for (const [id, photo] of photos) {
      const trip = byId.get(id);
      if (trip) cached[id] = { for: listCoverKey(trip), photo };
    }
    writeListCovers(cached);
    onFound(photos);
  }
}
