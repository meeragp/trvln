import type { IdeaKind, ReactionReason, Reaction, Sentiment, VibeDirection, VibeKey } from "@/lib/groupFeedback";

// Wording for group feedback, shared by the friend's page and the organizer's
// view so both say the same thing.

export const SENTIMENT_OPTIONS: { value: Sentiment; emoji: string; label: string; prompt: string }[] = [
  { value: "love", emoji: "😍", label: "Love it", prompt: "What are you most excited about?" },
  { value: "mostly_good", emoji: "👍", label: "Mostly good", prompt: "What would you tweak?" },
  { value: "needs_changes", emoji: "🛠️", label: "Needs changes", prompt: "What should change?" },
];

export type VibeCopy = {
  emoji: string;
  label: string;
  /** Shown under the label instead of the examples when the scale needs explaining. */
  question?: string;
  /** Segment labels for less / just right / more. */
  scale: [string, string, string];
  /** How a "less" / "more" answer reads back in the summary. */
  summary: [string, string];
};

// Food isn't a quantity: everyone eats the same number of meals. Its scale is
// casual to special; stored as less = more casual, more = more special (the
// revision step reads it that way too).
export const VIBE_LABELS: Record<VibeKey, VibeCopy> = {
  food: {
    emoji: "🍽️", label: "Food & drink", question: "Casual spots or special meals?",
    scale: ["More casual", "Just right", "More special"], summary: ["More casual meals", "More special meals"],
  },
  culture: { emoji: "🏛️", label: "Culture & sights", scale: ["Less", "Just right", "More"], summary: ["Less culture", "More culture"] },
  outdoors: { emoji: "🌿", label: "Outdoors", scale: ["Less", "Just right", "More"], summary: ["Less outdoors", "More outdoors"] },
  nightlife: { emoji: "🌙", label: "Nightlife", scale: ["Less", "Just right", "More"], summary: ["Less nightlife", "More nightlife"] },
  downtime: { emoji: "☕", label: "Downtime", scale: ["Less", "Just right", "More"], summary: ["Less downtime", "More downtime"] },
};

export const DIRECTIONS: VibeDirection[] = ["less", "just_right", "more"];

export const REACTION_OPTIONS: { value: Reaction; emoji: string; label: string }[] = [
  { value: "love", emoji: "😍", label: "Love" },
  { value: "fine", emoji: "👌", label: "Fine" },
  { value: "not_for_me", emoji: "🙅", label: "Not for me" },
];

export const REASON_OPTIONS: { value: ReactionReason; label: string }[] = [
  { value: "too_pricey", label: "Too pricey" },
  { value: "not_my_vibe", label: "Not my vibe" },
  { value: "timing", label: "Timing" },
  { value: "been_there", label: "Been there" },
];


/** How each kind of idea shows: an icon, and what's happening while it's read. */
export const IDEA_SOURCES: Record<IdeaKind, { emoji: string; name: string; reading: string }> = {
  tiktok: { emoji: "🎵", name: "TikTok", reading: "Watching the video…" },
  instagram: { emoji: "📸", name: "Instagram", reading: "Watching the post…" },
  maps: { emoji: "📍", name: "Google Maps", reading: "Finding the pin…" },
  link: { emoji: "🔗", name: "Link", reading: "Reading the page…" },
  place: { emoji: "📍", name: "Place", reading: "Looking it up…" },
};
