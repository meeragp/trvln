// Swapping one stop of a structured itinerary from the traveler's feedback.
// The replacement is a different place, so everything on the card that
// belongs to a place — its name, description, price and link — must come back
// with it; a card that keeps the old price or link describes two places at once.

import { type Coords, distanceKm } from "./distance.ts";

export type Vote = "up" | "down" | "neutral" | null;

export interface Replacement {
  name: string;
  description: string;
  // Dining: priceRange. Activities: cost. Absent when the model gave none.
  price?: string;
  // Activities: how long it takes. The old stop's length says nothing of the new one.
  duration?: string;
  // Where the card's link points: a search for the new place, never the old
  // place's site or booking page.
  url: string;
}

/** A Google Maps search for a place by name, narrowed to the area it is in. */
export const mapsSearchUrl = (name: string, area?: string): string => {
  const query = [name, area].map(s => (s ?? "").trim()).filter(Boolean).join(" ");
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
};

/**
 * What the model is told the traveler wants. A note sent without a vote (the
 * "request a change" button) is a request to change the stop to match it, and
 * the note is the one thing the replacement must satisfy.
 */
export const feedbackInstruction = (vote: Vote, comment: string | null | undefined, isDining: boolean): string => {
  const note = (comment ?? "").trim();
  const thing = isDining ? "restaurant" : "activity";
  const request = note
    ? `Their request: "${note}"
This request is the most important constraint. The replacement must clearly satisfy it, even where it departs from the trip's general budget or preferences (for example, "fancier" or "more upscale" means a noticeably more expensive, more refined place than the current one).`
    : "";

  if (vote === "down") {
    return `The user DISLIKES this ${thing} and wants a DIFFERENT alternative.
${request || "Find a completely different option that fits the trip better."}`;
  }
  if (vote === "neutral") {
    return `The user is INDIFFERENT about this ${thing}.
${request}
If there's a clearly better option available, suggest it. Otherwise, keep the current recommendation but maybe enhance the description.`;
  }
  // No vote: a change request from the comment box.
  return `The user wants this ${thing} CHANGED and replaced with a different one.
${request || "Find a different option that fits the trip better."}`;
};

// ── Not going in circles ────────────────────────────────────────────────────

const plain = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** "New Year's Eve dinner at Contramar" → "Contramar". */
const venueOf = (name: string) => name.split(/\s+(?:at|@)\s+/i).pop() ?? name;

/** Whether a suggestion is a place the traveler already turned down here. */
export const isRepeat = (name: string, rejected: string[], isDining: boolean): boolean => {
  const a = plain(name);
  if (!a) return false;
  return rejected.some(r => {
    const b = plain(r);
    if (!b) return false;
    if (a === b || a === plain(venueOf(r)) || plain(venueOf(name)) === b) return true;
    // "Mistral" and "Mistral Roma Norte" are one restaurant. Activities are
    // titles, where a longer one can be a different outing.
    return isDining && (` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `));
  });
};

/** Beyond this from everything else that day, a match is another city's place. Generous enough for a day's drive. */
export const FAR_KM = 150;

/** Whether a place is nowhere near any of these points. False when there is nothing to compare. */
export const isFar = (at: Coords | null | undefined, near: Coords[]): boolean =>
  !!at && near.length > 0 && near.every(p => distanceKm(p, at) > FAR_KM);

/**
 * Why a suggestion can't be used, in words the model can act on, or null when
 * it can. `taken` is what the plan already has: that day's restaurants for a
 * meal, every activity of the trip for an activity.
 */
export const swapProblem = (a: {
  name: string;
  isDining: boolean;
  rejected: string[];
  taken: string[];
  at?: Coords | null;
  near: Coords[];
  area?: string;
}): "repeat" | "taken" | "far" | null =>
  isRepeat(a.name, a.rejected, a.isDining) ? "repeat"
  : isRepeat(a.name, a.taken, a.isDining) ? "taken"
  : isFar(a.at, a.near) ? "far"
  : null;

export const problemText = (problem: "repeat" | "taken" | "far", name: string, area?: string): string => ({
  repeat: `"${name}" was already turned down for this stop. Pick a different place that satisfies the request.`,
  taken: `"${name}" is already in the plan. Pick a different place that satisfies the request.`,
  far: `"${name}" is not ${area ? `in or near ${area}` : "anywhere near this day's stops"}. Pick a place you are certain is there. If you know of none that fits the whole request, pick the closest fit that really is there.`,
}[problem]);

/** What was already tried at this stop. Empty on the first request. */
export const historyBlock = (rejected: string[], earlierRequests: string[]): string => [
  rejected.length
    ? `ALREADY TURNED DOWN FOR THIS STOP (never suggest any of these again):\n${rejected.map(n => `- ${n}`).join("\n")}`
    : "",
  earlierRequests.length
    ? `EARLIER REQUESTS FOR THIS STOP, oldest first (all still apply unless the latest request contradicts them):\n${earlierRequests.map(r => `- "${r}"`).join("\n")}`
    : "",
].filter(Boolean).join("\n\n");

// ── Live research for one swap ──────────────────────────────────────────────
// The model's memory holds neither this year's holiday menus nor which places
// are still open, so a request is searched before a replacement is picked.

export const SWAP_RESEARCH_INSTRUCTIONS = `You find real, currently operating places for one stop of a trip. Search the web before answering; when the first results are thin, search again with more specific queries. If the date is a holiday, look for what venues are actually doing that day (special menus, parties, live music, set-price tickets, closures), including how the venue announced it for this year.
Answer with 5 to 8 distinct options, best fit first, one line each: exact name; neighborhood; why it fits the request; typical price per person (say when it is an estimate); what it is doing on the date, or "not confirmed for this date". Every option must fit the whole request, not one word of it. Never present a guess as confirmed. No introduction and no closing remarks.`;

export const swapResearchQuery = (a: {
  itemContent: string;
  itemContext: string;
  itemDate?: string;
  itemPrice?: string;
  area?: string;
  travelers?: string;
  requests: string[]; // oldest first
  rejected: string[];
}): string => [
  `Find replacements for one stop of a trip${a.area ? ` to ${a.area}` : ""}.`,
  `The stop now: ${a.itemContent}${a.itemPrice ? ` (${a.itemPrice})` : ""}`,
  `When: ${[a.itemDate, a.itemContext].filter(Boolean).join(", ")}`,
  `What the traveler asked for: ${a.requests.map(r => `"${r}"`).join("; then ")}`,
  a.travelers ? `Traveling as: ${a.travelers}` : "",
  a.rejected.length ? `Already turned down, do not include: ${a.rejected.join("; ")}` : "",
].filter(Boolean).join("\n");

const stripFences = (text: string) =>
  text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();

/**
 * Reads the model's JSON reply into a replacement, or null when it is not a
 * usable one (not JSON, or missing a name or description).
 */
export const parseReplacement = (rawText: string, isDining: boolean, area?: string): Replacement | null => {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(stripFences(rawText));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  // Research carries [1]-style source marks, which mean nothing on a card.
  const str = (v: unknown) => (typeof v === "string" ? v.replace(/\s*\[\d+\]/g, "").trim() : "");
  const name = str(parsed.name);
  const description = str(parsed.description);
  if (!name || !description) return null;
  const cost = isDining ? parsed.priceRange : parsed.cost;
  const price = typeof cost === "number" ? String(cost) : str(cost);
  return {
    name,
    description,
    ...(price ? { price } : {}),
    ...(!isDining && str(parsed.duration) ? { duration: str(parsed.duration) } : {}),
    url: mapsSearchUrl(name, area),
  };
};
