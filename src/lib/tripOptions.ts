// Shaping the trip options on the results screen: passing on one (with or
// without saying why), leaving a note on one before it is written, and making
// room for more. The options themselves come from suggest-themes; what the
// traveler passed on is kept in their preferences, so every later suggestion
// for this trip steers away from it.
import type { ItineraryVariant } from "@/pages/Index";

export type PassedOption = {
  // The option's id, so a later option of this trip never reuses it.
  id?: string;
  name: string;
  destination?: string[];
  tagline?: string;
  reason?: string;
};

// Quick reasons offered beside the free text. Each reads as a preference
// about the whole trip, which is how suggest-themes is told to read them.
export const PASS_REASONS = [
  "Wrong season",
  "Too far",
  "Over budget",
  "Been there",
  "Not our vibe",
] as const;

// Cards on screen at most: past this the choice stops getting easier.
export const MAX_OPTIONS = 6;
// The server keeps at most this many passed options; the newest win.
const MAX_PASSED = 20;
const MAX_REASON = 500;

/** "Wrong time of year. Iceland in winter is too cold for us" */
export function composeReason(chips: string[], text: string): string {
  const typed = text.trim();
  return [...chips, ...(typed ? [typed] : [])].join(". ").slice(0, MAX_REASON);
}

/** What the next suggestion needs to know about an option they set aside. */
export function passedFrom(variant: ItineraryVariant, reason: string): PassedOption {
  return {
    id: variant.id,
    name: variant.name,
    ...(variant.destination?.length ? { destination: variant.destination } : {}),
    ...(variant.tagline ? { tagline: variant.tagline } : {}),
    ...(reason.trim() ? { reason: reason.trim() } : {}),
  };
}

export function addPassed(list: PassedOption[] | undefined, passed: PassedOption): PassedOption[] {
  return [...(list ?? []), passed].slice(-MAX_PASSED);
}

/**
 * The options without the one at `index`, and which one stays open. The open
 * trip stays open when another one goes; when the open one goes, the nearest
 * one already written opens in its place (or the nearest at all, if none is).
 */
export function withoutOption(
  options: ItineraryVariant[],
  index: number,
  activeIndex: number,
): { options: ItineraryVariant[]; activeIndex: number } {
  const next = options.filter((_, i) => i !== index);
  if (next.length === 0) return { options: next, activeIndex: 0 };
  if (index < activeIndex) return { options: next, activeIndex: activeIndex - 1 };
  if (index > activeIndex) return { options: next, activeIndex: Math.min(activeIndex, next.length - 1) };
  // The open one went: `index` is now where its right-hand neighbour sits.
  const byDistance = next
    .map((o, i) => ({ i, written: !!o.content, distance: Math.abs(i - index + 0.5) }))
    .sort((a, b) => Number(b.written) - Number(a.written) || a.distance - b.distance);
  return { options: next, activeIndex: byDistance[0].i };
}

/** An id not used by any option already on screen: state is keyed by it. */
export function uniqueOptionId(id: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(id)) return id;
  let n = 2;
  while (used.has(`${id}_${n}`)) n++;
  return `${id}_${n}`;
}

/** The options on screen, as suggest-themes is told about them, and as
 *  generate-itinerary is told about the ones beside the one it writes. */
export const currentOptions = (options: ItineraryVariant[]) =>
  options.map(o => ({
    name: o.name,
    ...(o.destination?.length ? { destination: o.destination } : {}),
    ...(o.tagline ? { tagline: o.tagline.slice(0, 400) } : {}),
    ...(o.shape ? { shape: o.shape } : {}),
  }));
