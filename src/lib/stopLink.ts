// Where an activity's or restaurant's card opens. Hikes have their own rule,
// in trailLink.ts.
import type { GeoPoint } from "@/types/itinerary";
import { isMapUrl, webUrl } from "./trailLink";

/** What the itinerary knows about where a stop is. */
type StopPlace = { mapQuery?: string; coords?: GeoPoint };

/**
 * The stop on Google Maps: the exact place when its id is known, else a search
 * for the place it happens at. Its title ("Kurimanzutto gallery walk") is
 * searched only when nothing better was saved, since it is often no place's name.
 */
const mapUrl = (name: string, where: string, place?: StopPlace): string => {
  const query = place?.coords?.placeName || place?.mapQuery?.trim() || `${name} ${where}`.trim();
  const id = place?.coords?.placeId;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}` +
    (id ? `&query_place_id=${encodeURIComponent(id)}` : "");
};

/**
 * Every stop opens somewhere: its own or booking page, else its place on the
 * map. A link that is not a usable web address counts as none, and a map
 * search the plan came with gives way to the exact place. Leave `place` out
 * for a swapped stop: it describes the old one.
 */
export const stopUrl = (url: string | undefined, name: string, where: string, place?: StopPlace): string => {
  const own = webUrl(url);
  return own && !(isMapUrl(own) && place?.coords?.placeId) ? own : mapUrl(name, where, place);
};

/** Any country's Tripadvisor: tripadvisor.com, tripadvisor.com.mx, tripadvisor.co.uk. */
const isTripadvisorUrl = (url?: string): boolean =>
  !!url && /(^|\.)tripadvisor\.[a-z.]+$/i.test(new URL(url).hostname);

/** A restaurant's link: as any stop's, but never Tripadvisor. */
export const restaurantUrl = (url: string | undefined, name: string, where: string, place?: StopPlace): string =>
  stopUrl(isTripadvisorUrl(webUrl(url)) ? undefined : url, name, where, place);
