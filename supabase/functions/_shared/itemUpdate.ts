// Swapping one stop of a structured itinerary from the traveler's feedback.
// The replacement is a different place, so everything on the card that
// belongs to a place — its name, description, price and link — must come back
// with it; a card that keeps the old price or link describes two places at once.

export type Vote = "up" | "down" | "neutral" | null;

export interface Replacement {
  name: string;
  description: string;
  // Dining: priceRange. Activities: cost. Absent when the model gave none.
  price?: string;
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
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const name = str(parsed.name);
  const description = str(parsed.description);
  if (!name || !description) return null;
  const price = str(isDining ? parsed.priceRange : parsed.cost);
  return {
    name,
    description,
    ...(price ? { price } : {}),
    url: mapsSearchUrl(name, area),
  };
};
