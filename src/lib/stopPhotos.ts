// A photo for each stop of a day, looked up when the day is first opened
// (supabase/functions/add-stop-photos) and saved on the trip by Google place
// id: a stop an edit moves elsewhere has another id, so never shows the old
// place's photo. Null marks a place with no photo worth showing, so it is not
// asked about again; its card keeps its icon.

import { mainDiningIdx } from "@/lib/dayRoute";
import { stopRole } from "@/lib/dayView";
import { isPhoto, momentsFor, needsPictures } from "@/lib/tripPictures";
import type { GeoPoint, ItineraryData, PlacePhoto } from "@/types/itinerary";

export type StopPhotosRequest = {
  stops: { placeId: string; label: string; names: string[]; placeName?: string }[];
  /** Photos the trip already shows, so no stop repeats one. */
  avoid: string[];
};

const MAX_STOPS = 12;
const MEALS: Record<string, string> = { Morning: "Breakfast", Afternoon: "Lunch", Evening: "Dinner" };

export const stopPhotoFor = (data: ItineraryData, coords: GeoPoint | undefined): PlacePhoto | null =>
  (coords?.placeId && data.stopPhotos?.[coords.placeId]) || null;

/** What to ask about a day's stops, or null when nothing on it needs a
 *  photo. Errands and a meal's alternatives have none. Waits for the trip's
 *  own pictures, whose photos the stops should not repeat. */
export function buildStopPhotosRequest(data: ItineraryData, dayIdx: number): StopPhotosRequest | null {
  const day = data.days?.[dayIdx];
  if (!day || day.locked || needsPictures(data)) return null;
  const stops = new Map<string, StopPhotosRequest["stops"][number]>();
  const add = (label: string, name: string, coords?: GeoPoint, mapQuery?: string) => {
    const placeId = coords?.placeId;
    if (!placeId || !name || stops.has(placeId) || data.stopPhotos?.[placeId] !== undefined) return;
    stops.set(placeId, {
      placeId,
      label: label.slice(0, 200),
      names: [name, mapQuery].filter((n): n is string => !!n).map(n => n.slice(0, 200)),
      ...(coords.placeName ? { placeName: coords.placeName.slice(0, 200) } : {}),
    });
  };
  for (const period of day.periods ?? []) {
    for (const a of period.activities ?? []) {
      if (stopRole(a) === "place") add(a.name, a.name, a.coords, a.mapQuery);
    }
    const meal = period.dining?.[mainDiningIdx(period.dining, () => false)];
    if (meal) add(`${MEALS[period.label] ?? "Meal"}: ${meal.name}`, meal.name, meal.coords);
  }
  if (stops.size === 0) return null;
  const used = [
    ...(momentsFor(data) ?? []).map(m => m.photo),
    ...(data.pictures?.days ?? []).map(d => d.photo),
    ...Object.values(data.stopPhotos ?? {}),
  ];
  return {
    stops: [...stops.values()].slice(0, MAX_STOPS),
    avoid: [...new Set(used.flatMap(p => (p ? [p.name] : [])))].slice(0, 60),
  };
}

/** The server's answer, kept only for places that were asked about. */
export function readStopPhotos(body: unknown, request: StopPhotosRequest): Record<string, PlacePhoto | null> | null {
  const photos = body && typeof body === "object" ? (body as Record<string, unknown>).photos : null;
  if (!photos || typeof photos !== "object") return null;
  const out: Record<string, PlacePhoto | null> = {};
  for (const { placeId } of request.stops) {
    const photo = (photos as Record<string, unknown>)[placeId];
    if (photo === null) out[placeId] = null;
    else if (isPhoto(photo)) out[placeId] = photo;
  }
  return out;
}

export const applyStopPhotos = (data: ItineraryData, found: Record<string, PlacePhoto | null>): ItineraryData =>
  Object.keys(found).length ? { ...data, stopPhotos: { ...data.stopPhotos, ...found } } : data;

/** Resolves to null on any failure, so the day is asked about another time. */
export async function fetchStopPhotos(request: StopPhotosRequest, headers: Record<string, string>) {
  try {
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/add-stop-photos`, {
      method: "POST",
      headers,
      body: JSON.stringify(request),
    });
    return response.ok ? readStopPhotos(await response.json(), request) : null;
  } catch {
    return null;
  }
}
