import type { CostTracker } from "./costs.ts";

// ============================================================================
// EACH HOTEL'S OWN PAGES
//
// A hotel pick is linked by search until this runs: the booking sites are
// asked for the hotel's name, and Expedia in particular ignores a name and
// shows the whole town. A property page needs the site's own id, which only a
// search can find, so each hotel is looked up — by find-stay-pages, which the
// app calls once the trip is on screen, so the plan never waits for it:
//
//   - Booking.com and Expedia property pages: one Perplexity search per hotel
//     on each site. Only URLs from the search results are used —
//     never one written in the answer, which can be made up — and only when
//     the result's title or address names the hotel.
//   - The hotel's own website: one Google Places Text Search per hotel, taken
//     only when the place found is lodging and carries the hotel's name.
//
// Vacation rentals and area picks ("Hotels in Chiado") name no property, so
// they keep their area searches. Nothing here throws, and nothing runs past
// the deadline: a hotel whose lookups fail or run late keeps its searches.
// ============================================================================

export type StayPages = {
  /** The option name these pages were found for. An edit that renames or
   *  replaces the option leaves pages that no longer belong to it, so they
   *  are used only while the name still matches. */
  for: string;
  booking?: string;
  expedia?: string;
  website?: string;
};

type Option = { name?: unknown; type?: unknown; pages?: StayPages };
type Location = { location?: unknown; options?: unknown };

const RENTAL_TYPE = /\b(apartment|rental|holiday let|house|home|villa|cabin|condo|chalet|cottage|flat|loft|bungalow|townhouse|airbnb|vrbo)s?\b/i;
const AREA_PICK = /^(hotels?|stays?|guesthouses?|hostels?) (in|near|around) /i;

export const norm = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim();

// Words every other hotel shares. "Hotel El Bosque" is found by "el bosque".
const GENERIC = new Set([
  "hotel", "hotels", "the", "and", "resort", "spa", "inn", "lodge", "suites", "suite", "boutique",
  "hostel", "guesthouse", "guest", "house", "b", "bb", "by", "at", "of", "de", "la", "le",
]);

/** The words that pick this hotel out from others in town. */
export function nameKeys(name: string): string[] {
  const words = norm(name).split(" ").filter(Boolean);
  const distinct = words.filter(w => !GENERIC.has(w));
  return distinct.length ? distinct : words;
}

/** True when every distinctive word of the name is in the text. */
export function namesHotel(name: string, text: string): boolean {
  const keys = nameKeys(name);
  if (keys.length === 0) return false;
  const hay = ` ${norm(text)} `;
  return keys.every(k => hay.includes(` ${k} `));
}

// Words a listing adds to a name without making it another hotel.
const LISTING_FILLER = new Set(["hotel", "hotels", "the", "and", "by"]);

/**
 * True when a listing's name is this hotel's name: it carries every
 * distinctive word of the name, and adds no word of its own beyond the town
 * and filler like "hotel" or "and". One-way matching is not enough where the name is mostly the
 * town — "Tahoe City Inn" is in "Pepper Tree Inn Tahoe City" word for word.
 */
export function sameHotel(name: string, listing: string, location = ""): boolean {
  if (!namesHotel(name, listing)) return false;
  const own = new Set(norm(name).split(" "));
  const place = new Set(norm(location).split(" "));
  return norm(listing).split(" ").every(w =>
    !w || own.has(w) || place.has(w) || LISTING_FILLER.has(w) || w.length <= 2 || /^\d+$/.test(w));
}

// The listing's own name, as a search result gives it: the title up to the
// first separator ("Pepper Tree Inn Tahoe City, Tahoe City – Updated Prices"),
// and the name a property page's address is built from.
function listingNames(r: SearchResult): string[] {
  const names: string[] = [];
  if (r.title) names.push(r.title.split(/\s[-–—|:]\s|[,(|–—]/)[0]);
  const booking = BOOKING_PAGE.exec(r.url);
  if (booking) names.push(booking[2].replace(/-/g, " "));
  const expedia = /\/([^/?#]+?)\.h\d+\.Hotel-Information/i.exec(r.url);
  // "Monteverde-Hotels-Hotel-El-Bosque": the name follows "-Hotels-".
  if (expedia) names.push(expedia[1].replace(/^.*?-Hotels-/i, "").replace(/-/g, " "));
  return names.filter(n => n.trim());
}

// A Booking.com property page: /hotel/<country>/<slug>.html, any language
// variant. Search, city and landmark pages are not property pages.
const BOOKING_PAGE = /^https?:\/\/(?:www\.)?booking\.com\/hotel\/([a-z]{2})\/([a-z0-9-]+?)(?:\.[a-z]{2}(?:-[a-z]{2})?)?\.html/i;
// An Expedia property page: .../<Name>.h<id>.Hotel-Information
const EXPEDIA_PAGE = /^https?:\/\/(?:www\.)?expedia\.[a-z.]+\/(?:[^?#]*?)\.?h(\d+)\.Hotel-Information/i;

/** A Booking.com property page, canonical and without its query. */
export function bookingPage(url: string): string | undefined {
  const m = BOOKING_PAGE.exec(url);
  return m ? `https://www.booking.com/hotel/${m[1].toLowerCase()}/${m[2].toLowerCase()}.html` : undefined;
}

/** An Expedia property page on expedia.com, canonical and without its query. */
export function expediaPage(url: string): string | undefined {
  const m = EXPEDIA_PAGE.exec(url);
  if (!m) return undefined;
  const path = new URL(url).pathname.replace(/^\//, "");
  return `https://www.expedia.com/${path}`;
}

// Social pages and directories are not the hotel's own site.
const NOT_OWN_SITE = /(^|\.)(facebook|instagram|tripadvisor|booking|expedia|hotels|airbnb|vrbo|agoda|trip|google)\.[a-z.]+$|(^|\.)(linktr\.ee|wa\.me)$/i;

export function ownSite(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    return NOT_OWN_SITE.test(u.hostname) ? undefined : u.toString();
  } catch {
    return undefined;
  }
}

type SearchResult = { url: string; title?: string };

/** Booking.com and Expedia pages for one hotel, from search results. */
export function pickPages(name: string, results: SearchResult[], location = ""): Pick<StayPages, "booking" | "expedia"> {
  const out: Pick<StayPages, "booking" | "expedia"> = {};
  for (const r of results) {
    if (!listingNames(r).some(listing => sameHotel(name, listing, location))) continue;
    const booking = bookingPage(r.url);
    if (booking && !out.booking) out.booking = booking;
    const expedia = expediaPage(r.url);
    if (expedia && !out.expedia) out.expedia = expedia;
  }
  return out;
}

// One search per site: a search asked for both sites at once tends to return
// one site's pages, or a town page, and miss the property on the other.
async function searchSite(
  name: string,
  location: string,
  site: "booking.com" | "expedia.com",
  apiKey: string,
  timeoutMs: number,
  costs?: CostTracker,
): Promise<{ results: SearchResult[]; note: string; failed?: boolean }> {
  try {
    const response = await fetch("https://api.perplexity.ai/chat/completions", {
      method: "POST",
      headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "sonar",
        // The answer is not read, only the results the search found.
        max_tokens: 30,
        search_domain_filter: [site],
        messages: [
          { role: "user", content: `${name}, ${location} ${site}` },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      return { results: [], note: `${site} HTTP ${response.status} ${body.slice(0, 120)}`, failed: true };
    }
    const data = await response.json();
    costs?.addPerplexity("stay_pages", "sonar", data.usage);
    const results: SearchResult[] = [];
    for (const r of Array.isArray(data.search_results) ? data.search_results : []) {
      if (r && typeof r.url === "string") results.push({ url: r.url, title: typeof r.title === "string" ? r.title : undefined });
    }
    for (const url of Array.isArray(data.citations) ? data.citations : []) {
      if (typeof url === "string" && !results.some(r => r.url === url)) results.push({ url });
    }
    // What came back, so a hotel left on its searches can be told apart from
    // a search that failed.
    const seen = results.slice(0, 5).map(r => r.url.replace(/^https?:\/\/(www\.)?/, "").slice(0, 80));
    return { results, note: `${site} ${results.length} result(s)${seen.length ? `: ${seen.join(" | ")}` : ""}` };
  } catch (error) {
    return { results: [], note: `${site} failed: ${error instanceof Error ? error.message : String(error)}`, failed: true };
  }
}

async function findWebsite(
  name: string,
  location: string,
  apiKey: string,
  timeoutMs: number,
): Promise<{ website?: string; requested: boolean; note: string; failed?: boolean }> {
  try {
    const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": "places.displayName,places.types,places.websiteUri",
      },
      body: JSON.stringify({ textQuery: `${name}, ${location}`, pageSize: 1 }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      return { requested: true, note: `places HTTP ${response.status} ${body.slice(0, 120)}`, failed: true };
    }
    const data = await response.json();
    const place = Array.isArray(data.places) ? data.places[0] : null;
    const types: unknown[] = Array.isArray(place?.types) ? place.types : [];
    const found = typeof place?.displayName?.text === "string" ? place.displayName.text : "";
    // A restaurant of the same name, or another hotel, is not this hotel.
    if (!types.includes("lodging") || !sameHotel(name, found, location)) {
      return { requested: true, note: `places found "${found || "nothing"}"${types.includes("lodging") ? "" : " (not lodging)"}` };
    }
    const website = ownSite(place.websiteUri);
    return { website, requested: true, note: `places "${found}" ${website ? "with" : "without"} website` };
  } catch (error) {
    return { requested: true, note: `places failed: ${error instanceof Error ? error.message : String(error)}`, failed: true };
  }
}

// A sonar search often takes 5–10s; the lookups overlap the day writers,
// which take far longer, so a generous timeout costs the traveler nothing.
const SEARCH_TIMEOUT_MS = 20_000;

export type StayPagesOptions = {
  perplexityKey?: string;
  placesKey?: string;
  costs?: CostTracker;
  /** Absolute epoch-ms after which no lookup starts or is waited for. */
  deadline: number;
  concurrency?: number;
};

/** The hotel picks that name a property, with the stop each belongs to. */
export function hotelPicks(accommodation: unknown): { option: Option; location: string }[] {
  const picks: { option: Option; location: string }[] = [];
  for (const loc of (Array.isArray(accommodation) ? accommodation : []) as Location[]) {
    const location = typeof loc?.location === "string" ? loc.location : "";
    for (const option of (Array.isArray(loc?.options) ? loc.options : []) as Option[]) {
      const name = typeof option?.name === "string" ? option.name.trim() : "";
      if (!name || AREA_PICK.test(name)) continue;
      if (RENTAL_TYPE.test(typeof option.type === "string" ? option.type : "") || /\b(airbnb|vrbo)\b/i.test(name)) continue;
      if (option.pages?.for === name) continue;
      picks.push({ option, location });
    }
  }
  return picks;
}

/** Attach `pages` to each hotel pick it can find them for, in place — `{ for }`
 *  alone when every lookup answered and none found the hotel. Never throws. */
export async function findStayPages(accommodation: unknown, opts: StayPagesOptions): Promise<void> {
  try {
    if (!opts.perplexityKey && !opts.placesKey) return;
    const picks = hotelPicks(accommodation);
    if (picks.length === 0) return;
    const start = Date.now();
    const queue = [...picks];
    let placesRequests = 0;
    let found = 0;
    // Set at the deadline: a lookup that lands later must not change a plan
    // that has already been sent.
    let closed = false;
    const worker = async () => {
      for (let p = queue.shift(); p; p = queue.shift()) {
        const remaining = opts.deadline - Date.now();
        if (remaining < 1_000) { queue.length = 0; return; }
        const name = String(p.option.name).trim();
        const timeout = Math.min(SEARCH_TIMEOUT_MS, remaining);
        const none = Promise.resolve({ results: [] as SearchResult[], note: "", failed: false });
        const [booking, expedia, site] = await Promise.all([
          opts.perplexityKey ? searchSite(name, p.location, "booking.com", opts.perplexityKey, timeout, opts.costs) : none,
          opts.perplexityKey ? searchSite(name, p.location, "expedia.com", opts.perplexityKey, timeout, opts.costs) : none,
          opts.placesKey ? findWebsite(name, p.location, opts.placesKey, timeout) : Promise.resolve({ requested: false, note: "" } as { website?: string; requested: boolean; note: string; failed?: boolean }),
        ]);
        if (site.requested) placesRequests++;
        const pages: StayPages = {
          for: name,
          ...pickPages(name, [...booking.results, ...expedia.results], p.location),
          ...(site.website ? { website: site.website } : {}),
        };
        console.log(`[stayPages] "${name}", ${p.location}: booking=${pages.booking ? "found" : "none"} ` +
          `expedia=${pages.expedia ? "found" : "none"} website=${pages.website ? "found" : "none"} — ` +
          [booking.note, expedia.note, site.note].filter(Boolean).join("; "));
        if (closed) continue;
        if (pages.booking || pages.expedia || pages.website) {
          p.option.pages = pages;
          found++;
        } else if (!booking.failed && !expedia.failed && !site.failed) {
          // Every lookup answered and none named the hotel: recorded as
          // looked, so it is not paid for again. A lookup that failed leaves
          // the hotel unmarked, to be tried another time.
          p.option.pages = { for: name };
        }
      }
    };
    // Bounded by the deadline even if a request ignores its timeout.
    const work = Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 6, queue.length) }, worker));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([work, new Promise(r => { timer = setTimeout(r, Math.max(0, opts.deadline - Date.now())); })]);
    clearTimeout(timer);
    closed = true;
    if (placesRequests) opts.costs?.addGooglePlaces("stay_pages_places", placesRequests);
    console.log(`[stayPages] ${found}/${picks.length} hotel(s) given their own pages in ${Date.now() - start}ms`);
  } catch (error) {
    console.error("[stayPages] unexpected failure — stays keep their searches:", error);
  }
}
