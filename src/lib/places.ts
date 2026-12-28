// The trip's list of places. It holds what the traveler typed and what was
// read from their notes, photos and saved posts, so the same place can turn up
// several times in different words, and a country can turn up beside the lake
// inside it. The lake is what they want to see: it is never dropped because
// its country is already listed.

/** What the planner functions accept. */
export const MAX_PLACES = 20;
const MAX_PLACE_LENGTH = 100;

/** "Laguna 69 (near Huaraz), Peru" as ["laguna 69", "peru"]. */
const parts = (place: string): string[] =>
  place
    .replace(/\(.*?\)/g, " ")
    .normalize("NFD").replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(",")
    .map(p => p.replace(/[^\p{L}\p{N}]+/gu, " ").trim())
    .filter(Boolean);

// "Humantay Lake" in a caption is "Laguna Humantay" on the photo
const KIND = /\b(?:the|lake|laguna|lago|lac|desert|oasis|mountain|mount|mt|rainforest)\b/g;
const bareName = (name: string) => name.replace(KIND, " ").replace(/\s+/g, " ").trim() || name;

/** The same place, allowing for one naming more of where it is. "Portland,
 *  Oregon" and "Portland, Maine" are two places. */
export function samePlace(a: string, b: string): boolean {
  const [nameA, ...whereA] = parts(a);
  const [nameB, ...whereB] = parts(b);
  if (!nameA || !nameB || bareName(nameA) !== bareName(nameB)) return false;
  return whereA.length === 0 || whereB.length === 0 || whereA.some(w => whereB.includes(w));
}

/** Whether `broad` is only the country (or region) that `place` is in. */
function isAreaOf(broad: string, place: string): boolean {
  const area = parts(broad);
  const inside = parts(place);
  return area.length === 1 && inside.length > 1 && inside[inside.length - 1] === area[0];
}

/** `places` with the found ones added: repeats are skipped, and so is a
 *  country when somewhere in it is already named. */
export function addPlaces(
  places: string[],
  found: string[],
  isDismissed: (place: string) => boolean = () => false,
): string[] {
  const next = [...places];
  for (const raw of found) {
    const place = raw.trim().slice(0, MAX_PLACE_LENGTH).trim();
    if (!place || next.length >= MAX_PLACES || isDismissed(place)) continue;
    if (next.some(p => samePlace(p, place))) continue;
    if ([...next, ...found].some(p => isAreaOf(place, p) && !isDismissed(p))) continue;
    next.push(place);
  }
  return next;
}

/** One short name for where the trip goes: the country when the list is
 *  several places in it, else the first place. */
export function tripPlaceName(places: string[]): string {
  const first = places[0] ?? "";
  if (places.length < 3) return first;
  const country = (p: string) => p.split(",").pop()!.trim();
  const shared = country(first);
  return first.includes(",") && places.every(p => country(p).toLowerCase() === shared.toLowerCase()) ? shared : first;
}
