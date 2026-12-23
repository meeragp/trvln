// Where a hike's card opens. A trail is better read on AllTrails (length,
// elevation, recent conditions) than as a pin on Google Maps, so a hike links
// to its AllTrails page instead of a map search.
//
// AllTrails has no text-search URL (its /explore page ignores a typed
// location), so when the itinerary carries no AllTrails link of its own the
// card goes through DuckDuckGo's "first result" redirect, limited to
// alltrails.com: one click lands on the trail's AllTrails page.

/** The link as a usable web address, or undefined: a blank, "N/A", or a
 *  javascript: link is no link. A bare "www.example.com/x" gets https://. */
export const webUrl = (url?: string): string | undefined => {
  const raw = (url ?? "").trim();
  if (!raw) return undefined;
  const withProto = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(raw) ? `https://${raw}` : null;
  if (!withProto) return undefined;
  try {
    const u = new URL(withProto);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
};

const HIKE_NAME = /\b(hikes?|hiking|trails?|trailheads?|trek|treks|trekking)\b/i;

/** Whether a stop is a hike: tagged as one, or named as one. */
export function isHike(stop: { name?: string; tags?: string[] }): boolean {
  const tags = stop.tags ?? [];
  if (tags.includes("transit")) return false;
  return tags.includes("hiking") || HIKE_NAME.test(stop.name ?? "");
}

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
};

export const isAllTrailsUrl = (url?: string): boolean => {
  const host = url ? hostOf(url) : null;
  return !!host && (host === "alltrails.com" || host.endsWith(".alltrails.com"));
};

/** A map search or a map short link: a pin, not a page about the place. */
export const isMapUrl = (url?: string): boolean => {
  if (!url) return false;
  const host = hostOf(url);
  if (!host) return false;
  if (host === "maps.google.com" || host === "goo.gl" || host === "maps.app.goo.gl") return true;
  return /(^|\.)google\.[a-z.]+$/.test(host) && /^\/maps\b/.test(new URL(url).pathname);
};

/** The trail on AllTrails, found by its name and the area it is in. */
export const allTrailsUrl = (name: string, where?: string): string => {
  const query = [name, where].map(s => (s ?? "").trim()).filter(Boolean).join(" ");
  return `https://duckduckgo.com/?q=${encodeURIComponent(`\\site:alltrails.com ${query}`)}`;
};

/**
 * The link for a hike's card: its own AllTrails page when the itinerary has
 * one, a booking page when it has one (a guided hike), and otherwise the trail
 * on AllTrails — never a map search.
 */
export const hikeUrl = (url: string | undefined, name: string, where: string): string => {
  const own = webUrl(url);
  return own && !isMapUrl(own) ? own : allTrailsUrl(name, where);
};
