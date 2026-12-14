// One Google Places text search, counted on the caller's cost tracker. Used
// to check revision stops (with opening hours) and to place friends' ideas.

import type { CostTracker } from "./costs.ts";
import type { OpeningPeriod } from "./revisionChecks.ts";

export interface PlaceHit {
  location: { lat: number; lng: number } | null;
  placeId?: string;
  name?: string;
  hours?: OpeningPeriod[] | null;
}

export function placesSearch(
  costs: CostTracker,
  opts: { phase: string; hours?: boolean; logTag: string },
): (query: string) => Promise<PlaceHit | null> {
  return async (query) => {
    const apiKey = Deno.env.get("GOOGLE_PLACES_API_KEY")?.trim();
    if (!apiKey) return null;
    try {
      const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": apiKey,
          // Opening hours are billed at a higher tier: ask only when needed.
          "X-Goog-FieldMask": opts.hours
            ? "places.id,places.location,places.displayName,places.regularOpeningHours.periods"
            : "places.id,places.location,places.displayName",
        },
        body: JSON.stringify({ textQuery: query, pageSize: 1 }),
        signal: AbortSignal.timeout(5_000),
      });
      costs.addGooglePlaces(opts.phase, 1);
      if (!response.ok) {
        console.error(`[${opts.logTag}] places ${response.status} for "${query}"`);
        return null;
      }
      const data = await response.json();
      const place = Array.isArray(data.places) ? data.places[0] : null;
      if (!place) return null;
      const lat = place.location?.latitude;
      const lng = place.location?.longitude;
      const periods = place.regularOpeningHours?.periods;
      return {
        location: typeof lat === "number" && typeof lng === "number" ? { lat, lng } : null,
        ...(typeof place.id === "string" ? { placeId: place.id } : {}),
        ...(typeof place.displayName?.text === "string" ? { name: place.displayName.text } : {}),
        ...(opts.hours ? { hours: Array.isArray(periods) && periods.length ? periods as OpeningPeriod[] : null } : {}),
      };
    } catch (e) {
      console.error(`[${opts.logTag}] places lookup failed for "${query}":`, e instanceof Error ? e.message : e);
      return null;
    }
  };
}
