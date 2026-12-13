// The organizer's side of group feedback (the trip-feedback function): who
// has opened the theme's link, who has weighed in, every piece of feedback
// with its author, and an AI summary of it.
//
// PRIVACY: everything here is for the trip's owner only (rule 1). Every
// action checks ownership first; anyone else gets the same 404 as a trip that
// doesn't exist.

import type { FeedbackStore, TripVersionRow } from "./feedbackStore.ts";
import { cleanSummary, feedbackFingerprint, type FeedbackSummary, type SummaryPerson, summaryPrompt } from "./feedbackSummary.ts";
import { latestPublished, type HandlerResult } from "./shareTrip.ts";
import { tripHeadline } from "./shareLink.ts";
import { listStops } from "./stopIds.ts";
import { vibeSections } from "./vibeSections.ts";

export type OrganizerFeedbackInput =
  | { action: "get"; tripId: string; variantId: string; version?: number }
  | { action: "summary"; tripId: string; variantId: string; version?: number };

/** Calls the model; returns its raw tool input (checked here) and the model that answered. */
export type Summarize = (prompt: { system: string; user: string }) => Promise<{ raw: unknown; model: string }>;

export interface OrganizerFeedbackDeps {
  store: FeedbackStore;
  summarize?: Summarize;
}

const fail = (status: number, error: string): HandlerResult => ({ status, body: { error } });

const published = (versions: TripVersionRow[]) =>
  versions.filter(v => v.status === "published" || v.status === "locked");

async function load(deps: OrganizerFeedbackDeps, userId: string | null, input: OrganizerFeedbackInput) {
  if (!userId) return { error: fail(401, "sign_in_required") };
  const trip = await deps.store.getSavedTrip(input.tripId);
  if (!trip || trip.user_id !== userId) return { error: fail(404, "trip_not_found") };
  const versions = published(await deps.store.listVersions(trip.id, input.variantId));
  const current = latestPublished(versions);
  if (!current) return { error: fail(404, "not_shared") };
  const shown = input.version === undefined ? current : versions.find(v => v.version_number === input.version);
  if (!shown) return { error: fail(404, "version_not_found") };

  const [participants, feedback, opens, link] = await Promise.all([
    deps.store.listParticipants(trip.id),
    deps.store.listVersionFeedback(shown.id),
    deps.store.listLinkOpens(trip.id),
    deps.store.getLiveLink(trip.id, input.variantId),
  ]);
  const stops = listStops(shown.itinerary);

  // Everyone with something on this version, then everyone else who joined,
  // in the order they joined.
  const people: (SummaryPerson & { id: string; joinedAt: string; lastSeenAt: string })[] = participants.map(p => ({
    id: p.id,
    name: p.display_name,
    joinedAt: p.created_at,
    lastSeenAt: p.last_seen_at,
    overall: feedback.overall.find(o => o.participant_id === p.id) ?? null,
    vibes: feedback.vibes.filter(v => v.participant_id === p.id),
    stops: feedback.stops.filter(r => r.participant_id === p.id),
  }));

  const themeOpens = opens.filter(o => o.properties?.variant_id === input.variantId);
  const openedDevices = new Set(themeOpens.map(o => o.properties?.device).filter(d => typeof d === "string"));
  const openedBy = new Set(themeOpens.map(o => o.participant_id).filter((x): x is string => !!x));

  return { trip, versions, current, shown, people, stops, link, openedDevices, openedBy };
}

type Loaded = Exclude<Awaited<ReturnType<typeof load>>, { error: HandlerResult }>;

function tallies({ people, stops, shown }: Loaded) {
  const sentiments = { love: 0, mostly_good: 0, needs_changes: 0 };
  for (const p of people) if (p.overall) sentiments[p.overall.sentiment]++;

  const sections = vibeSections(shown.itinerary);
  const vibes = sections.map(({ key }) => {
    const t = { key, more: 0, just_right: 0, less: 0 };
    for (const p of people) for (const v of p.vibes) if (v.vibe_key === key) t[v.direction]++;
    return t;
  });

  const byStop = new Map(stops.map(s => [s.id, s]));
  const stopTallies = new Map<string, {
    stopId: string; name: string; dayNumber: number; periodLabel: string;
    love: string[]; fine: string[]; notForMe: string[]; reasons: Record<string, number>;
  }>();
  for (const p of people) {
    for (const r of p.stops) {
      const stop = byStop.get(r.stop_id);
      if (!stop) continue;
      const t = stopTallies.get(r.stop_id) ?? {
        stopId: r.stop_id, name: stop.name, dayNumber: stop.dayNumber, periodLabel: stop.periodLabel,
        love: [], fine: [], notForMe: [], reasons: {},
      };
      (r.reaction === "love" ? t.love : r.reaction === "fine" ? t.fine : t.notForMe).push(p.name);
      for (const reason of r.reasons) t.reasons[reason] = (t.reasons[reason] ?? 0) + 1;
      stopTallies.set(r.stop_id, t);
    }
  }
  // Most contested first, then most loved.
  const stopList = [...stopTallies.values()].sort((a, b) =>
    b.notForMe.length - a.notForMe.length || b.love.length - a.love.length || a.dayNumber - b.dayNumber);

  return { sentiments, vibes, stops: stopList };
}

const hasAnything = (p: SummaryPerson) => !!p.overall || p.vibes.length > 0 || p.stops.length > 0;

export async function handleOrganizerFeedback(
  deps: OrganizerFeedbackDeps,
  userId: string | null,
  input: OrganizerFeedbackInput,
): Promise<HandlerResult> {
  const loaded = await load(deps, userId, input);
  if ("error" in loaded) return loaded.error!;
  const { trip, versions, current, shown, people, stops, link, openedDevices, openedBy } = loaded;
  const withFeedback = people.filter(hasAnything);
  const fingerprint = await feedbackFingerprint(withFeedback);

  if (input.action === "summary") {
    if (!withFeedback.length) return { status: 200, body: { summary: null, reason: "no_feedback" } };
    let summary = await deps.store.getSummary(shown.id, fingerprint) as FeedbackSummary | null;
    if (!summary) {
      if (!deps.summarize) return fail(503, "summary_unavailable");
      const { title } = tripHeadline(trip.title, trip.preferences, shown.itinerary);
      const prompt = summaryPrompt(title, link?.organizer_name ?? null, withFeedback, stops);
      const names = withFeedback.map(p => p.name);
      // One retry for an answer that didn't fit the shape.
      for (let attempt = 0; attempt < 2 && !summary; attempt++) {
        const { raw } = await deps.summarize(prompt);
        summary = cleanSummary(raw, names);
      }
      if (!summary) return fail(502, "summary_failed");
      await deps.store.saveSummary(shown.id, fingerprint, summary);
    }
    await deps.store.logEvent({
      name: "summary_viewed",
      trip_id: trip.id,
      trip_version_id: shown.id,
      version_number: shown.version_number,
      inviter_id: trip.user_id,
      user_id: userId,
      properties: { variant_id: input.variantId, people: withFeedback.length },
    });
    return { status: 200, body: { summary } };
  }

  // get
  const cached = withFeedback.length ? await deps.store.getSummary(shown.id, fingerprint) : null;
  return {
    status: 200,
    body: {
      version: {
        number: shown.version_number,
        isCurrent: shown.id === current.id,
        publishedAt: shown.published_at,
      },
      versions: versions.map(v => ({ number: v.version_number, publishedAt: v.published_at })),
      linkToken: link?.token ?? null,
      counts: {
        opened: openedDevices.size,
        joined: people.length,
        weighedIn: people.filter(p => p.overall).length,
      },
      people: people.map(p => ({
        name: p.name,
        joinedAt: p.joinedAt,
        lastSeenAt: p.lastSeenAt,
        openedThisTheme: openedBy.has(p.id) || hasAnything(p),
        overall: p.overall ? { sentiment: p.overall.sentiment, note: p.overall.note, at: p.overall.updated_at } : null,
        vibes: Object.fromEntries(p.vibes.map(v => [v.vibe_key, v.direction])),
        stops: p.stops
          .map(r => {
            const stop = stops.find(s => s.id === r.stop_id);
            return stop && {
              stopId: r.stop_id, name: stop.name, dayNumber: stop.dayNumber,
              reaction: r.reaction, reasons: r.reasons, note: r.note,
            };
          })
          .filter(Boolean),
      })),
      tallies: tallies(loaded),
      summary: cached ?? null,
      hasFeedback: withFeedback.length > 0,
    },
  };
}
