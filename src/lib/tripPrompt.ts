import type { TripPreferences } from "@/components/TripInputForm";

/** The part of a trip that is the traveler's own: what they wrote and what
 *  they dropped in. Logistics (dates, airport, budget) are left out on
 *  purpose: they read like a form, and the trip pages show them elsewhere. */

const URL_PATTERN = /\bhttps?:\/\/\S+|\bwww\.\S+/gi;

/** What the traveler wrote, as one line: pasted links (already shown as
 *  inspiration) taken out and the spacing tidied. Empty when they wrote
 *  nothing but links, or nothing at all. */
export function tripWish(preferences: Pick<TripPreferences, "additionalNotes"> | null | undefined): string {
  const notes = preferences?.additionalNotes;
  if (typeof notes !== "string") return "";
  return notes
    .replace(URL_PATTERN, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:·•-]+|[\s,;:·•-]+$/g, "")
    .trim();
}

/** Up to `max` pictures of the inspiration the traveler dropped in: a photo
 *  as it is, a video by its first frame. Only stored URLs count, since a
 *  `blob:` preview dies with the tab that made it. */
export function inspirationThumbs(
  preferences: Pick<TripPreferences, "media"> | null | undefined,
  max = 3,
): string[] {
  const media = Array.isArray(preferences?.media) ? preferences.media : [];
  const lasting = (u: unknown): u is string =>
    typeof u === "string" && u.length > 0 && !u.startsWith("blob:");
  const thumbs: string[] = [];
  for (const item of media) {
    if (!item) continue;
    const picture = item.type === "video"
      // An uploaded video's url is the video itself, so prefer a frame; an
      // imported post's url and preview are already its cover image.
      ? [item.frameUrls?.[0], item.preview].find(lasting)
      : [item.url, item.preview].find(lasting);
    if (picture && !thumbs.includes(picture)) thumbs.push(picture);
    if (thumbs.length >= max) break;
  }
  return thumbs;
}
