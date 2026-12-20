import type { ItineraryData, PlacePhoto } from "@/types/itinerary";
import type { SharedTripPreferences } from "@/lib/share";
import { functionHeaders } from "@/lib/supabase";
import { getDeviceToken } from "@/lib/device";

// Group feedback links: /t/<token>. A link shares one theme of a saved trip,
// or the whole trip (every theme, to compare and pick between); the invitee
// page reads it through the trip-link function, and the organizer creates it
// through share-trip. See supabase/functions/_shared/tripLink.ts
// for what each call returns and the privacy rules on it.

export const FEEDBACK_PATH_PREFIX = "/t/";

export const feedbackUrlFor = (token: string, origin: string = window.location.origin): string =>
  `${origin}${FEEDBACK_PATH_PREFIX}${token}`;

export const isFeedbackToken = (token: string | undefined): token is string =>
  !!token && /^[0-9a-f]{32}$/.test(token);

const functionUrl = (name: string) => `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${name}`;

/** The link's cover photo as an image (what link previews load). */
export const coverImageUrl = (token: string) => `${functionUrl("share-cover")}?token=${token}`;

export class FeedbackApiError extends Error {
  constructor(public status: number, public code: string) {
    super(code);
  }
}

async function post<T>(fn: string, body: unknown, headers: Record<string, string>): Promise<T> {
  const response = await fetch(functionUrl(fn), { method: "POST", headers, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new FeedbackApiError(response.status, typeof data?.error === "string" ? data.error : "request_failed");
  return data as T;
}

// ── Organizer ────────────────────────────────────────────────────────────────

export type ShareThemeResult = {
  token: string;
  organizerName: string | null;
  versionNumber: number;
  /** Present when the server had to mint stop ids: adopt it as the theme's structuredData. */
  itinerary?: ItineraryData;
};

export const shareTheme = async (tripId: string, variantId: string, organizerName: string | null) =>
  post<ShareThemeResult>("share-trip", { action: "share", tripId, variantId, organizerName }, await functionHeaders());

export const unshareTheme = async (tripId: string, variantId: string) =>
  post<{ ok: true }>("share-trip", { action: "unshare", tripId, variantId }, await functionHeaders());

export type ShareWholeTripResult = {
  token: string;
  organizerName: string | null;
  /** The themes the link carries: every one written out when it was shared. */
  variantIds: string[];
  /** Themes whose stop ids the server minted: adopt each as that theme's structuredData. */
  itineraries?: Record<string, ItineraryData>;
};

/** One link for every written-out theme. Sharing again adds any written since. */
export const shareWholeTrip = async (tripId: string, organizerName: string | null) =>
  post<ShareWholeTripResult>("share-trip", { action: "share", tripId, variantId: null, organizerName }, await functionHeaders());

export const unshareWholeTrip = async (tripId: string) =>
  post<{ ok: true }>("share-trip", { action: "unshare", tripId, variantId: null }, await functionHeaders());

// What the group said about one shared theme, for its organizer only.
export type CrewSummary = {
  verdict: string;
  keep: { what: string; why: string; who: string[] }[];
  change: { what: string; why: string; who: string[] }[];
  decide: { what: string; options: { choice: string; who: string[] }[] }[];
};

export type CrewPerson = {
  name: string;
  joinedAt: string;
  lastSeenAt: string;
  openedThisTheme: boolean;
  overall: { sentiment: Sentiment; note: string | null; at: string } | null;
  vibes: Partial<Record<VibeKey, VibeDirection>>;
  stops: { stopId: string; name: string; dayNumber: number; reaction: Reaction; reasons: ReactionReason[]; note: string | null }[];
};

export type CrewIdea = {
  id: string;
  by: string;
  source: "tiktok" | "instagram" | "maps" | "link" | "place";
  sourceText: string;
  url: string | null;
  label: string;
  note: string | null;
  status: "pending" | "ready" | "error";
  summary: string | null;
  thumbnailUrl: string | null;
  place: { name: string; kind: "activity" | "restaurant" | null; lat: number | null; lng: number | null } | null;
  stop: { id: string; name: string | null; dayNumber: number | null } | null;
  at: string;
};

export type CrewFeedback = {
  /** changelog: what this version changed from the one before (empty for the first). */
  version: { number: number; isCurrent: boolean; publishedAt: string | null; changelog?: ChangelogEntry[] };
  versions: { number: number; publishedAt: string | null }[];
  linkToken: string | null;
  counts: { opened: number; joined: number; weighedIn: number };
  people: CrewPerson[];
  tallies: {
    sentiments: Record<Sentiment, number>;
    vibes: ({ key: VibeKey } & Record<VibeDirection, number>)[];
    stops: {
      stopId: string; name: string; dayNumber: number; periodLabel: string;
      love: string[]; fine: string[]; notForMe: string[]; reasons: Partial<Record<ReactionReason, number>>;
    }[];
  };
  /** Every idea friends sent for this version, with who sent it. */
  ideas?: CrewIdea[];
  /** Which theme each friend would pick, for every theme of the trip (whole-trip links). */
  picks?: { variantId: string; names: string[] }[];
  summary: CrewSummary | null;
  hasFeedback: boolean;
  /** The pending "Revise with feedback" proposal on the current version. */
  proposal: Proposal | null;
};

export type ChangeType = "swap" | "reorder" | "cut" | "add";
export type ChangeFlag = { kind: "hours" | "travel" | "unverified"; text: string };
export type ProposedChange = {
  id: string;
  type: ChangeType;
  stopId: string | null;
  stopName: string | null;
  newStop: { id: string; kind: "activity" | "dining"; name: string; description: string; priceRange?: string; duration?: string } | null;
  to: { day: number; period: string } | null;
  summary: string;
  reason: string;
  /** The feedback behind the change, with names: the organizer's eyes only. */
  refs: { key: string; count: number; label: string; names: string[] }[];
  bookAhead: { add: { item: string; leadTime: string }[]; remove: string[] };
  flags: ChangeFlag[];
  decision: "accepted" | "rejected" | null;
};
export type Proposal = { id: string; status: string; createdAt: string; changes: ProposedChange[] };

export type Published = {
  versionNumber: number;
  itinerary: ItineraryData;
  changelog: { change_type: string; summary: string; reason: string }[];
  bookAhead: { added: string[]; removed: string[] };
  skipped: string[];
};

export const crewFeedback = async (tripId: string, variantId: string, version?: number) =>
  post<CrewFeedback>("trip-feedback", { action: "get", tripId, variantId, ...(version ? { version } : {}) }, await functionHeaders());

export const reviseTheme = async (tripId: string, variantId: string) =>
  post<{ proposal: Proposal | null; reason?: string }>("trip-feedback", { action: "revise", tripId, variantId }, await functionHeaders());

export const decideChange = async (
  tripId: string, variantId: string, proposalId: string,
  target: { changeId: string } | { all: true },
  decision: "accepted" | "rejected" | null,
) =>
  post<{ proposal: Proposal }>("trip-feedback", { action: "decide", tripId, variantId, proposalId, decision, ...target }, await functionHeaders());

export const publishRevision = async (tripId: string, variantId: string, proposalId: string) =>
  post<Published>("trip-feedback", { action: "publish", tripId, variantId, proposalId }, await functionHeaders());

export const crewSummary = async (tripId: string, variantId: string, version?: number) =>
  post<{ summary: CrewSummary | null; reason?: string }>(
    "trip-feedback", { action: "summary", tripId, variantId, ...(version ? { version } : {}) }, await functionHeaders(),
  );

// ── Invitee ──────────────────────────────────────────────────────────────────

export type LinkHeader = {
  title: string;
  dates: string | null;
  organizerName: string | null;
  hasCover: boolean;
  /** Present on a whole-trip link: how many options it carries. */
  optionCount?: number;
};

/** One option on a whole-trip link, at its current version. */
export type LinkOption = {
  id: string;
  name: string;
  emoji: string;
  tagline: string | null;
  versionNumber: number;
  itinerary: unknown;
  /** The photo on the organizer's card for it, so friends see the same one. */
  cover?: PlacePhoto | null;
  /** Whether you've given your take on it. */
  weighedIn: boolean;
};

/** A whole-trip link's options: the one on screen, and the one you'd pick (yours only). */
export type LinkOptions = { active: string; myPick: string | null; list: LinkOption[] };

export type ChangelogEntry = { changeType: string | null; summary: string; reason: string };

export type Sentiment = "love" | "mostly_good" | "needs_changes";
export type Reaction = "love" | "fine" | "not_for_me";
export type ReactionReason = "too_pricey" | "not_my_vibe" | "timing" | "been_there";
export type VibeKey = "food" | "culture" | "outdoors" | "nightlife" | "downtime";
export type VibeDirection = "more" | "just_right" | "less";

export type StopReaction = { reaction: Reaction; reasons: ReactionReason[]; note: string | null };

export type IdeaKind = "tiktok" | "instagram" | "maps" | "link" | "place";
export type IdeaStatus = "pending" | "ready" | "error";

/** A place or link this person suggested, for the trip or instead of one stop. */
export type MyIdea = {
  id: string;
  stopId: string | null;
  stopName: string | null;
  kind: IdeaKind;
  url: string | null;
  note: string | null;
  status: IdeaStatus;
  /** The place if it was found, else the page title or what was typed. */
  label: string;
  place: { name: string } | null;
  summary: string | null;
  thumbnailUrl: string | null;
};

/** This person's own feedback on the version they're looking at. Never anyone else's. */
export type MyFeedback = {
  overall: { sentiment: Sentiment; note: string | null } | null;
  vibes: Partial<Record<VibeKey, VibeDirection>>;
  stops: Record<string, StopReaction>;
  ideas?: MyIdea[];
};

/** Who has weighed in (first names) out of everyone who has joined. No content. */
export type Participation = { weighedIn: number; joined: number; names: string[] };

export type FeedbackState = { mine: MyFeedback; status: Participation };

/** The plan, as someone who has joined with a first name sees it. */
export type JoinedView = {
  trip: LinkHeader & { preferences: SharedTripPreferences };
  version: {
    number: number;
    isCurrent: boolean;
    publishedAt: string | null;
    itinerary: unknown;
    changelog: ChangelogEntry[];
  };
  versions: { number: number; publishedAt: string | null }[];
  /** Whole-trip links only. `version` and `feedback` are then about options.active. */
  options?: LinkOptions;
  me: { name: string };
  feedback: FeedbackState & {
    /** False on an earlier version: feedback goes on the latest only. */
    open: boolean;
    vibeSections: { key: VibeKey; examples: string[] }[];
  };
};

/** Before joining the server sends only whose trip it is, where and when: the
 *  plan itself waits for a first name. */
export type GatedView = { trip: LinkHeader; version: null; versions: []; me: null };

export type LinkView = JoinedView | GatedView;

export const isJoined = (view: LinkView): view is JoinedView => view.me != null;

const inviteeHeaders = (): Record<string, string> => ({
  "Content-Type": "application/json",
  apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  "x-device-token": getDeviceToken(),
});

/**
 * Which link, and on a whole-trip link which option, a call is about. A plain
 * token is a one-theme link (or, for view, the whole trip's default option).
 */
export type LinkTarget = string | { token: string; variantId: string };

const on = (target: LinkTarget) =>
  (typeof target === "string" ? { token: target } : { token: target.token, variantId: target.variantId });

/** The token alone, for keys and per-link state. */
export const linkKey = (target: LinkTarget) =>
  (typeof target === "string" ? target : `${target.token}:${target.variantId}`);

export const viewLink = (target: LinkTarget, version?: number) =>
  post<LinkView>("trip-link", { action: "view", ...on(target), ...(version ? { version } : {}) }, inviteeHeaders());

export const joinLink = (target: LinkTarget, name: string) =>
  post<JoinedView>("trip-link", { action: "join", ...on(target), name }, inviteeHeaders());

export const sendOverall = (target: LinkTarget, sentiment: Sentiment, note: string | null) =>
  post<FeedbackState>("trip-link", { action: "overall", ...on(target), sentiment, note }, inviteeHeaders());

export const sendVibes = (target: LinkTarget, vibes: Partial<Record<VibeKey, VibeDirection>>) =>
  post<FeedbackState>("trip-link", { action: "vibes", ...on(target), vibes }, inviteeHeaders());

/** A null reaction takes the reaction back. */
export const sendReaction = (
  target: LinkTarget,
  stopId: string,
  reaction: Reaction | null,
  details: { reasons?: ReactionReason[]; note?: string | null } = {},
) => post<FeedbackState>("trip-link", { action: "react", ...on(target), stopId, reaction, ...details }, inviteeHeaders());

/** Which option you'd pick on a whole-trip link; null takes it back. Only the organizer sees it. */
export const pickOption = (token: string, variantId: string | null) =>
  post<{ myPick: string | null }>("trip-link", { action: "pick", token, variantId }, inviteeHeaders());

export type IdeasState = { ideas: MyIdea[] };

/** Anything pasted: a TikTok, Instagram or Google Maps link, any link, a sentence with a link, or a place's name. */
export const addIdea = (target: LinkTarget, text: string, details: { note?: string | null; stopId?: string | null } = {}) =>
  post<IdeasState>("trip-link", { action: "idea", ...on(target), text, ...details }, inviteeHeaders());

export const removeIdea = (target: LinkTarget, ideaId: string) =>
  post<IdeasState>("trip-link", { action: "idea_remove", ...on(target), ideaId }, inviteeHeaders());

/** This person's ideas again, while some are still being read. */
export const myIdeas = (target: LinkTarget) =>
  post<IdeasState>("trip-link", { action: "ideas", ...on(target) }, inviteeHeaders());

export type CoverInfo = { imageUrl: string; attributions: { displayName: string; uri?: string }[] };

/** The cover photo straight from Google, with the credit its terms require shown. Null when there is none. */
export async function coverInfo(token: string): Promise<CoverInfo | null> {
  try {
    const response = await fetch(`${coverImageUrl(token)}&info=1`);
    if (!response.ok) return null;
    const data = await response.json();
    return typeof data?.imageUrl === "string" ? data : null;
  } catch {
    return null;
  }
}
