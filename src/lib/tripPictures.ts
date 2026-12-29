// The trip chooser's photos and effort lines are looked up after the trip is
// on screen (supabase/functions/add-trip-pictures), so the plan never waits
// for them. Until they land, the overview shows the highlights as a list and
// the day strip shows each day without a photo.
//
// The answer is saved on the trip as `pictures`, marked with the highlights
// and day titles it was made for, so a trip is looked up once, and again only
// when an edit changes those.

import { activityKey, diningKey } from "@/lib/dayRoute";
import type { DayPicture, ItineraryData, ItineraryDay, PlacePhoto, TravelMode, TripMoment, TripPictures } from "@/types/itinerary";

const MAX_MOMENTS = 5;

// Raised when the server picks photos better; new pictures are marked with it.
// Older ones are kept while they are at least OLDEST_KEPT_VERSION. 2: a search limited to attractions no longer takes the top
// attraction whatever its name, and moments and days at one place get
// different photos of it. 3: that search again finds a sight Google names in
// another language ("Valley of the Moon"), once the first search showed the
// name is a real place. 4: each moment says which day and stop it is, and a
// highlight no day contains is dropped. 5: a place far from the trip, or that
// only shares a word like "Laguna", is no longer taken, nor a photo of
// somewhere else.
export const PICTURES_VERSION = 5;

// The oldest pictures still shown. Raising this looks up every older trip again
// as it is opened, each of its options a paid lookup (about $0.45), so raise it
// only when old pictures can't be used or are bad enough to pay for. Before 4,
// moments did not say which day they are on.
export const OLDEST_KEPT_VERSION = 4;

// Pictures that can still be shown, or nothing.
const currentPictures = (data: ItineraryData | undefined): TripPictures | undefined =>
  (data?.pictures?.version ?? 0) >= OLDEST_KEPT_VERSION ? data!.pictures : undefined;
const MAX_STOPS = 10;
// The most days one lookup takes. Later days show without a photo.
const MAX_DAYS = 30;

export type PicturesRequest = {
  destination: string;
  highlights: string[];
  days: { dayNumber: number; title: string; location: string; transitNote?: string; overview?: string; stops: string[]; meals?: string[]; near?: { lat: number; lng: number } }[];
  near?: { lat: number; lng: number };
};

export type PicturesResponse = {
  moments: TripMoment[];
  days: { dayNumber: number; effort?: string; photo?: PlacePhoto | null; travel?: DayPicture["travel"] }[];
};

const highlightsOf = (data: ItineraryData) => (data.summary?.highlights ?? []).slice(0, MAX_MOMENTS);

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

// A day the generator could not write has nothing to picture.
const picturable = (data: ItineraryData) => (data.days ?? []).filter(d => !d.generationFailed && d.title).slice(0, MAX_DAYS);

/** The trip's moments, if they were made for its current highlights. */
export function momentsFor(data: ItineraryData | undefined): TripMoment[] | null {
  const p = currentPictures(data);
  if (!p || !sameList(p.forHighlights, highlightsOf(data!)) || p.moments.length === 0) return null;
  return p.moments;
}

/** A day's picture, if it was made for the day as it is now titled. */
export function dayPictureFor(data: ItineraryData | undefined, day: ItineraryDay): DayPicture | null {
  return currentPictures(data)?.days.find(d => d.dayNumber === day.dayNumber && d.for === day.title) ?? null;
}

/** The photo that stands for the whole trip: its first moment's, else its
 *  first day's. */
export function coverPhoto(data: ItineraryData | undefined): PlacePhoto | null {
  const moment = momentsFor(data)?.find(m => m.photo)?.photo;
  if (moment) return moment;
  for (const day of data?.days ?? []) {
    const photo = dayPictureFor(data, day)?.photo;
    if (photo) return photo;
  }
  return null;
}

/** True when the trip has no pictures for its current highlights or days. */
export function needsPictures(data: ItineraryData | undefined): boolean {
  if (!data || !data.summary?.destination) return false;
  const days = picturable(data);
  if (days.length === 0) return false;
  const pictures = currentPictures(data);
  if (!pictures) return true;
  if (!sameList(pictures.forHighlights, highlightsOf(data))) return true;
  return days.some(d => !dayPictureFor(data, d));
}

// How a stop is named to the pictures lookup, and so how a moment's stop
// comes back.
const stopLabel = (stop: { name?: string; mapQuery?: string }) =>
  (stop.mapQuery || stop.name || "").trim().slice(0, 200);

/** Where the trip plans a moment: the day's index and, when the moment is one
 *  stop on it, that stop's key (lib/dayRoute.ts). Null when the moment has no
 *  day, or an edit has since removed it. */
export function momentTarget(data: ItineraryData, moment: TripMoment): { dayIdx: number; stopKey?: string } | null {
  if (moment.dayNumber === undefined) return null;
  const dayIdx = (data.days ?? []).findIndex(d => d.dayNumber === moment.dayNumber);
  const day = data.days?.[dayIdx];
  if (!day) return null;
  const wanted = moment.stop?.trim().toLowerCase();
  if (!wanted) return { dayIdx };
  const same = (s: { name?: string; mapQuery?: string }) =>
    stopLabel(s).toLowerCase() === wanted || (s.name ?? "").trim().toLowerCase() === wanted;
  for (const [p, period] of (day.periods ?? []).entries()) {
    const a = (period.activities ?? []).findIndex(same);
    if (a >= 0) return { dayIdx, stopKey: activityKey(dayIdx, p, a) };
    const o = (period.dining ?? []).findIndex(same);
    if (o >= 0) return { dayIdx, stopKey: diningKey(dayIdx, p, o) };
  }
  return { dayIdx };
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

const middle = (points: { lat: number; lng: number }[]) =>
  ({ lat: median(points.map(p => p.lat)), lng: median(points.map(p => p.lng)) });

export function buildPicturesRequest(data: ItineraryData): PicturesRequest {
  const points: { lat: number; lng: number }[] = [];
  const days = picturable(data).map(d => {
    const stops: string[] = [];
    const meals: string[] = [];
    const dayPoints: { lat: number; lng: number }[] = [];
    for (const period of d.periods ?? []) {
      for (const a of period.activities ?? []) {
        if (a.coords) dayPoints.push(a.coords);
        const stop = stopLabel(a);
        if (stop && !stops.includes(stop)) stops.push(stop);
      }
      for (const o of period.dining ?? []) {
        const meal = stopLabel(o);
        if (meal && !meals.includes(meal)) meals.push(meal);
      }
    }
    points.push(...dayPoints);
    return {
      dayNumber: d.dayNumber,
      title: d.title.slice(0, 200),
      location: (d.location ?? "").slice(0, 200),
      ...(d.transitNote ? { transitNote: d.transitNote.slice(0, 400) } : {}),
      ...(d.overview ? { overview: d.overview.slice(0, 800) } : {}),
      stops: stops.slice(0, MAX_STOPS),
      ...(meals.length ? { meals: meals.slice(0, MAX_STOPS) } : {}),
      ...(dayPoints.length ? { near: middle(dayPoints) } : {}),
    };
  });
  return {
    destination: data.summary.destination.slice(0, 200),
    highlights: highlightsOf(data).map(h => h.slice(0, 300)),
    days,
    ...(points.length ? { near: middle(points) } : {}),
  };
}

/** The trip with the looked-up pictures attached, marked with what they were
 *  made for. */
export function applyTripPictures(data: ItineraryData, request: PicturesRequest, found: PicturesResponse): ItineraryData {
  // Marked with the trip's own words: the request's are cut to length, and a
  // cut one would never match, so the trip would be looked up on every visit.
  const titleOf = new Map(picturable(data).map(d => [d.dayNumber, d.title]));
  const pictures: TripPictures = {
    version: PICTURES_VERSION,
    forHighlights: highlightsOf(data),
    moments: found.moments,
    days: found.days.flatMap(d => {
      const title = titleOf.get(d.dayNumber);
      return title ? [{ ...d, for: title }] : [];
    }),
  };
  // Days the answer left out still count as looked up, so they are not asked
  // about again on every visit; they show without a photo.
  for (const d of request.days) {
    if (!pictures.days.some(p => p.dayNumber === d.dayNumber)) pictures.days.push({ dayNumber: d.dayNumber, for: titleOf.get(d.dayNumber) ?? d.title });
  }
  return { ...data, pictures };
}

const MODES: TravelMode[] = ["flight", "drive", "train", "bus", "boat", "walk"];

export const isPhoto = (p: unknown): p is PlacePhoto =>
  !!p && typeof p === "object" &&
  typeof (p as PlacePhoto).name === "string" && /^places\/[^/]+\/photos\/[^/]+$/.test((p as PlacePhoto).name) &&
  typeof (p as PlacePhoto).placeId === "string" && Array.isArray((p as PlacePhoto).attributions);

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** The server's answer, kept only where it has the shape the page draws. */
export function readPicturesResponse(body: unknown): PicturesResponse | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (!Array.isArray(b.moments) || !Array.isArray(b.days)) return null;
  const moments = b.moments.flatMap((m): TripMoment[] => {
    if (!m || typeof m !== "object") return [];
    const r = m as Record<string, unknown>;
    const title = str(r.title);
    if (!title) return [];
    const dayNumber = typeof r.dayNumber === "number" && Number.isInteger(r.dayNumber) ? r.dayNumber : undefined;
    const stop = dayNumber !== undefined ? str(r.stop) : undefined;
    return [{
      title,
      effort: str(r.effort),
      photo: isPhoto(r.photo) ? r.photo : null,
      ...(dayNumber !== undefined ? { dayNumber } : {}),
      ...(stop ? { stop } : {}),
    }];
  });
  const days = b.days.flatMap((d): PicturesResponse["days"] => {
    if (!d || typeof d !== "object") return [];
    const r = d as Record<string, unknown>;
    if (typeof r.dayNumber !== "number") return [];
    const t = r.travel as Record<string, unknown> | null | undefined;
    const travel = t && str(t.from) && str(t.to) && MODES.includes(t.mode as TravelMode)
      ? { from: str(t.from)!, to: str(t.to)!, mode: t.mode as TravelMode }
      : null;
    return [{ dayNumber: r.dayNumber, effort: str(r.effort), photo: isPhoto(r.photo) ? r.photo : null, travel }];
  });
  return { moments, days };
}

/** Ask the server for this trip's pictures. Resolves to null on any failure,
 *  so the trip is asked about again another time. */
export async function fetchTripPictures(request: PicturesRequest, headers: Record<string, string>): Promise<PicturesResponse | null> {
  try {
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/add-trip-pictures`, {
      method: "POST",
      headers,
      body: JSON.stringify(request),
    });
    if (!response.ok) return null;
    return readPicturesResponse(await response.json());
  } catch {
    return null;
  }
}

/** Where an <img> loads a Places photo from. Google's photo names expire, so
 *  its size and author go along: the server finds the same photo again by them. */
export function photoSrc(photo: PlacePhoto, width: 400 | 800 | 1200 = 800): string {
  const by = photo.attributions[0]?.displayName;
  return `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/place-photo?name=${encodeURIComponent(photo.name)}&w=${width}` +
    (photo.width && photo.height ? `&pw=${photo.width}&ph=${photo.height}` : "") +
    (by ? `&by=${encodeURIComponent(by)}` : "");
}

/** Where a trip option goes, as short as it can be said. */
export const variantPlace = (variant: { structuredData?: ItineraryData; destination?: string[] }): string =>
  variant.structuredData?.summary?.destination || variant.destination?.[0] || "";

// ---- Covers for trip options not written yet (supabase/functions/trip-covers)

type CoverVariant = {
  id: string;
  name: string;
  tagline?: string;
  structuredData?: ItineraryData;
  destination?: string[];
  cover?: { for?: string; photo: PlacePhoto | null };
};

/** What a cover is found from: the option's name and tagline. A cover is
 *  kept only for the option it was found for, so one that landed on another
 *  trip's option of the same id (ids repeat across trips) is not shown.
 *  "when" marks covers found knowing the trip's month: ones found before
 *  could show the wrong season (ski runs on a summer trip), so they no
 *  longer count, and a written trip shows its own highlights instead. */
export const coverKey = (variant: { name: string; tagline?: string }): string =>
  JSON.stringify([variant.name, variant.tagline ?? "", "when"]);

const ownCover = (variant: CoverVariant) =>
  variant.cover && variant.cover.for === coverKey(variant) ? variant.cover : undefined;

/** The photo on a trip option's card. One looked up for the option itself
 *  comes first, so the card keeps its photo once the trip is written. */
export function variantCover(variant: CoverVariant): PlacePhoto | null {
  return ownCover(variant)?.photo ?? coverPhoto(variant.structuredData);
}

/** True when an option has no card photo. One looked up without finding a
 *  photo is asked about again (once a visit: the page remembers what it
 *  asked), since a miss is often the model or Google failing for a moment,
 *  and a saved miss would leave the card without a photo for good. */
export function needsCover(variant: CoverVariant): boolean {
  return !ownCover(variant)?.photo && !coverPhoto(variant.structuredData) && !!variant.name;
}

export type CoverOption = { id: string; name: string; tagline?: string; place: string; when?: string };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The trip's month, for picking a cover that looks like its season:
 *  "August", "August–September", or the month the traveler typed. */
export function tripMonth(startDate?: Date | null, endDate?: Date | null, targetMonth?: string): string | undefined {
  const valid = (d?: Date | null): d is Date => d instanceof Date && !Number.isNaN(d.getTime());
  if (valid(startDate)) {
    const from = MONTHS[startDate.getMonth()];
    const to = valid(endDate) ? MONTHS[endDate.getMonth()] : from;
    return to === from ? from : `${from}–${to}`;
  }
  return targetMonth?.trim() ? targetMonth.trim().slice(0, 80) : undefined;
}

/** What to ask trip-covers about an option, or null without a place. The
 *  place is the option's own, else the trip's destination. */
export function coverOption(variant: CoverVariant, destination: string, when?: string): CoverOption | null {
  const place = (variantPlace(variant) || destination).trim();
  if (!place || !variant.name) return null;
  return {
    id: variant.id,
    name: variant.name.slice(0, 200),
    ...(variant.tagline ? { tagline: variant.tagline.slice(0, 400) } : {}),
    place: place.slice(0, 200),
    ...(when ? { when: when.slice(0, 80) } : {}),
  };
}

/** Card photos by option id, or null when the lookup failed (to be tried
 *  again another time). */
export async function fetchTripCovers(options: CoverOption[], headers: Record<string, string>): Promise<Map<string, PlacePhoto | null> | null> {
  try {
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/trip-covers`, {
      method: "POST",
      headers,
      body: JSON.stringify({ options }),
    });
    if (!response.ok) return null;
    const body = await response.json();
    if (!Array.isArray(body?.covers)) return null;
    const out = new Map<string, PlacePhoto | null>();
    for (const c of body.covers) {
      if (!c || typeof c.id !== "string") continue;
      out.set(c.id, isPhoto(c.photo) ? c.photo : null);
    }
    return out;
  } catch {
    return null;
  }
}
