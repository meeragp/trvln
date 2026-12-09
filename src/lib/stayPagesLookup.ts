// Each hotel's own Booking.com, Expedia and website pages are looked up after
// the trip is on screen (supabase/functions/find-stay-pages), so the plan never
// waits for them. Until they land, a hotel is linked by search.
//
// The answer is saved on the option as `pages`, keyed by the name it was found
// for — `{ for }` alone when the lookup answered and found nothing — so a
// hotel is looked up once, and again only if an edit renames or replaces it.

import type { ItineraryData, StayPages } from "@/types/itinerary";
import { isVacationRental } from "@/lib/stayLinks";

export type StayToLookUp = { name: string; location: string; type?: string };
export type FoundStayPages = { name: string; location: string; pages: StayPages };

// Matches the server's limit on one request.
const MAX_PER_REQUEST = 12;

// An area pick ("Hotels in Chiado") names no property to look up.
const AREA_PICK = /^(hotels?|stays?|guesthouses?|hostels?) (in|near|around) /i;

const keyOf = (location: string, name: string) => `${location}\u0000${name}`;

/** The hotels on this trip with no lookup recorded for their current name. */
export function staysToLookUp(data: ItineraryData): StayToLookUp[] {
  const out: StayToLookUp[] = [];
  const seen = new Set<string>();
  for (const loc of data.accommodation ?? []) {
    for (const opt of loc.options ?? []) {
      const name = opt.name?.trim();
      if (!name || AREA_PICK.test(name) || isVacationRental(opt)) continue;
      if (opt.pages?.for === opt.name) continue;
      const key = keyOf(loc.location, name);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ name, location: loc.location, ...(opt.type ? { type: opt.type } : {}) });
    }
  }
  return out.slice(0, MAX_PER_REQUEST);
}

/** The trip with the found pages attached. The same object when none apply. */
export function applyStayPages(data: ItineraryData, found: FoundStayPages[]): ItineraryData {
  const byKey = new Map(found.map(f => [keyOf(f.location, f.name), f.pages]));
  let changed = false;
  const accommodation = data.accommodation.map(loc => {
    let locChanged = false;
    const options = loc.options.map(opt => {
      const pages = byKey.get(keyOf(loc.location, opt.name?.trim() ?? ""));
      // Only pages found for this exact name; the option may have been
      // renamed while the lookup ran.
      if (!pages || pages.for !== opt.name?.trim() || opt.pages?.for === opt.name) return opt;
      locChanged = true;
      return { ...opt, pages: { ...pages, for: opt.name } };
    });
    if (!locChanged) return loc;
    changed = true;
    return { ...loc, options };
  });
  return changed ? { ...data, accommodation } : data;
}

/** Ask the server to look these hotels up. Resolves to [] on any failure. */
export async function fetchStayPages(stays: StayToLookUp[], headers: Record<string, string>): Promise<FoundStayPages[]> {
  if (stays.length === 0) return [];
  try {
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/find-stay-pages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ stays }),
    });
    if (!response.ok) return [];
    const body = await response.json() as { stays?: unknown };
    if (!Array.isArray(body.stays)) return [];
    return body.stays.filter((s): s is FoundStayPages =>
      !!s && typeof s === "object" &&
      typeof (s as FoundStayPages).name === "string" &&
      typeof (s as FoundStayPages).location === "string" &&
      !!(s as FoundStayPages).pages && typeof (s as FoundStayPages).pages.for === "string");
  } catch {
    return [];
  }
}
