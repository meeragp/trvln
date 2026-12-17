import type { TripPreferences } from "@/components/TripInputForm";
import type { MediaItem } from "@/components/MediaDropZone";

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

export interface InspirationItem {
  /** A picture of it: a photo as it is, a video by its first frame. */
  thumb: string;
  kind: "photo" | "video";
  /** The post's own words, cut to a short title; "" when it had none. */
  title: string;
  /** Where the app read it as being, when it was read on its own. */
  places: string[];
  platform: "TikTok" | "Instagram" | "";
  author: string;
  /** The post to open, for an imported one. */
  href: string;
}

const lasting = (u: unknown): u is string =>
  typeof u === "string" && u.length > 0 && !u.startsWith("blob:");

/** A picture of the item that outlives the tab: a stored photo, or a video's
 *  first frame (an uploaded video's url is the video itself; an imported
 *  post's url and preview are already its cover). */
function thumbOf(item: MediaItem): string | undefined {
  return item.type === "video"
    ? [item.frameUrls?.[0], item.preview, item.sourceUrl ? item.url : undefined].find(lasting)
    : [item.url, item.preview].find(lasting);
}

function platformOf(href: string): InspirationItem["platform"] {
  if (/tiktok\.com/i.test(href)) return "TikTok";
  if (/instagram\.com/i.test(href)) return "Instagram";
  return "";
}

/** A caption as a title: its first line, without links, hashtags or
 *  mentions, cut at a word near `max` characters. */
export function postTitle(caption: string | undefined, max = 60): string {
  if (!caption) return "";
  const line = caption
    .split(/\n/)
    .map(l => l.replace(URL_PATTERN, " ").replace(/[#@][\p{L}\p{N}_.]+/gu, " ").replace(/\s+/g, " ").trim())
    .find(l => /[\p{L}\p{N}]/u.test(l)) ?? "";
  const tidy = line.replace(/^[\s,;:·•|-]+|[\s,;:·•|-]+$/g, "");
  if (tidy.length <= max) return tidy;
  const cut = tidy.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:·•|-]+$/, "")}…`;
}

const SOCIAL_LINK = /https?:\/\/[^\s,]*(?:tiktok\.com|instagram\.com)[^\s,]*/gi;

/** An imported post: its url is its cover, the first of its frames. An
 *  uploaded video's url is the video itself. */
const isImported = (item: MediaItem) =>
  item.type === "video" && !!item.url && item.url === item.frameUrls?.[0];

/** Trips made before imported posts kept their link: the links are still in
 *  the notes, where they were pasted, in the order they were imported. Paired
 *  only when the counts agree, so a link is never put on the wrong post. */
function legacyLinks(media: MediaItem[], notes: unknown): Map<MediaItem, string> {
  const pairs = new Map<MediaItem, string>();
  if (typeof notes !== "string") return pairs;
  const kept = new Set(media.map(m => m?.sourceUrl).filter(Boolean));
  const links = [...new Set((notes.match(SOCIAL_LINK) ?? []).map(u => u.replace(/[.,;)\]]+$/, "")))]
    .filter(u => !kept.has(u));
  const unlinked = media.filter(m => m && isImported(m) && !m.sourceUrl);
  if (links.length === 0 || links.length !== unlinked.length) return pairs;
  unlinked.forEach((m, i) => pairs.set(m, links[i]));
  return pairs;
}

/** The inspiration the traveler dropped in, ready to show: up to `max`
 *  items that have a lasting picture, without repeats. */
export function inspirationItems(
  preferences: Pick<TripPreferences, "media" | "additionalNotes"> | Pick<TripPreferences, "media"> | null | undefined,
  max = 4,
): InspirationItem[] {
  const media = Array.isArray(preferences?.media) ? preferences.media : [];
  const recovered = legacyLinks(media, preferences && "additionalNotes" in preferences ? preferences.additionalNotes : undefined);
  const items: InspirationItem[] = [];
  for (const item of media) {
    if (!item || typeof item !== "object") continue;
    const thumb = thumbOf(item);
    if (!thumb || items.some(i => i.thumb === thumb)) continue;
    const link = item.sourceUrl || recovered.get(item);
    const href = typeof link === "string" && /^https:\/\//i.test(link) ? link : "";
    // A TikTok link names its poster even when the service could not
    const handle = href.match(/tiktok\.com\/@([\w.]+)/i)?.[1];
    items.push({
      thumb,
      kind: item.type === "video" ? "video" : "photo",
      title: postTitle(item.caption),
      places: Array.isArray(item.places) ? item.places.filter(p => typeof p === "string" && p.trim()) : [],
      platform: platformOf(href),
      author: (typeof item.author === "string" && item.author.trim()) || (handle ? `@${handle}` : ""),
      href,
    });
    if (items.length >= max) break;
  }
  return items;
}

/** Pin places read from some media to the one item they came from. The
 *  reader is given a batch of pictures and names places for the batch, so
 *  only a batch from a single item can say where that item is; any other
 *  batch leaves the media as it was. */
export function withItemPlaces(media: MediaItem[], readUrls: string[], places: string[]): MediaItem[] {
  if (places.length === 0 || readUrls.length === 0) return media;
  const read = new Set(readUrls);
  const owners = media
    .map((item, i) => ({ item, i }))
    .filter(({ item }) => (item.url && read.has(item.url)) || item.frameUrls?.some(u => read.has(u)));
  if (owners.length !== 1) return media;
  const { item, i } = owners[0];
  const merged = [...(item.places ?? [])];
  for (const p of places) if (!merged.some(m => m.toLowerCase() === p.toLowerCase())) merged.push(p);
  const next = [...media];
  next[i] = { ...item, places: merged };
  return next;
}
