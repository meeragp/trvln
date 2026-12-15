// An in-memory FeedbackStore for tests: same contract as the Supabase one,
// including the one-live-link-per-theme and one-participant-per-device rules
// the database enforces with unique indexes.

import type {
  EventInput, FeedbackStore, InspirationRow, OverallRow, ParticipantRow, RevisionProposalRow, SavedTripRow, ShareLinkRow,
  StopReactionRow, TripVersionRow, VibeRow,
} from "../feedbackStore.ts";

let seq = 0;
const id = (prefix: string) => `${prefix}-${++seq}`;
const stamp = () => new Date(Date.UTC(2026, 11, 1, 0, 0, seq)).toISOString();

export interface MemoryFeedbackStore extends FeedbackStore {
  trips: SavedTripRow[];
  links: ShareLinkRow[];
  versions: TripVersionRow[];
  participants: ParticipantRow[];
  events: EventInput[];
  legacyTokensCleared: string[];
  overall: (OverallRow & { created_at: string })[];
  vibes: VibeRow[];
  stopReactions: StopReactionRow[];
  summaries: { trip_version_id: string; feedback_fingerprint: string; summary: unknown }[];
  proposals: RevisionProposalRow[];
  ideas: InspirationRow[];
  picks: { participant_id: string; trip_id: string; variant_id: string }[];
}

export function memoryFeedbackStore(trips: SavedTripRow[] = []): MemoryFeedbackStore {
  const s: MemoryFeedbackStore = {
    trips: structuredClone(trips),
    links: [],
    versions: [],
    participants: [],
    events: [],
    legacyTokensCleared: [],
    overall: [],
    vibes: [],
    stopReactions: [],
    summaries: [],
    proposals: [],
    ideas: [],
    picks: [],

    getSavedTrip: async tripId => structuredClone(s.trips.find(t => t.id === tripId) ?? null),
    async setSavedTripVariants(tripId, variants) {
      const t = s.trips.find(t => t.id === tripId);
      if (t) t.variants = structuredClone(variants);
    },
    async clearLegacyShareToken(tripId) { s.legacyTokensCleared.push(tripId); },

    getLiveLink: async (tripId, variantId) =>
      s.links.find(l => l.trip_id === tripId && l.variant_id === variantId && !l.revoked_at) ?? null,
    getLiveLinkByToken: async token => s.links.find(l => l.token === token && !l.revoked_at) ?? null,
    async insertLink(row) {
      const existing = await s.getLiveLink(row.trip_id, row.variant_id);
      if (existing) return existing;
      const link = { ...row, id: id("link"), created_at: stamp(), revoked_at: null };
      s.links.push(link);
      return link;
    },
    async updateLink(linkId, patch) {
      const l = s.links.find(l => l.id === linkId);
      if (l) Object.assign(l, patch);
    },
    async revokeLink(linkId) {
      const l = s.links.find(l => l.id === linkId);
      if (l) l.revoked_at = stamp();
    },

    listVersions: async (tripId, variantId) =>
      s.versions.filter(v => v.trip_id === tripId && v.variant_id === variantId)
        .sort((a, b) => a.version_number - b.version_number),
    async insertVersion({ created_by: _by, ...row }) {
      const v = { ...structuredClone(row), id: id("ver"), created_at: stamp() } as TripVersionRow;
      s.versions.push(v);
      return v;
    },

    findParticipant: async (tripId, hash) =>
      s.participants.find(p => p.trip_id === tripId && p.device_token_hash === hash) ?? null,
    async insertParticipant(row) {
      const existing = await s.findParticipant(row.trip_id, row.device_token_hash);
      if (existing) return { row: existing, created: false };
      const p = { ...row, id: id("part"), created_at: stamp(), last_seen_at: stamp() };
      s.participants.push(p);
      return { row: p, created: true };
    },
    async updateParticipant(pid, patch) {
      const p = s.participants.find(p => p.id === pid);
      if (p) Object.assign(p, patch);
    },
    countParticipants: async tripId => s.participants.filter(p => p.trip_id === tripId).length,

    async getMyFeedback(pid, vid) {
      const mine = <T extends { participant_id: string; trip_version_id: string }>(rows: T[]) =>
        structuredClone(rows.filter(r => r.participant_id === pid && r.trip_version_id === vid));
      const [overall] = mine(s.overall);
      return { overall: overall ?? null, vibes: mine(s.vibes), stops: mine(s.stopReactions) };
    },
    async upsertOverall(row) {
      const i = s.overall.findIndex(o => o.participant_id === row.participant_id && o.trip_version_id === row.trip_version_id);
      if (i >= 0) s.overall[i] = { ...s.overall[i], ...row, updated_at: stamp() };
      else s.overall.push({ ...row, created_at: stamp(), updated_at: stamp() });
    },
    async replaceVibes(pid, vid, rows) {
      s.vibes = s.vibes.filter(v => !(v.participant_id === pid && v.trip_version_id === vid));
      s.vibes.push(...rows.map(r => ({ ...r, updated_at: stamp() })));
    },
    async upsertStopReaction(row) {
      await s.deleteStopReaction(row.participant_id, row.trip_version_id, row.stop_id);
      s.stopReactions.push({ ...structuredClone(row), updated_at: stamp() });
    },
    async deleteStopReaction(pid, vid, stopId) {
      s.stopReactions = s.stopReactions.filter(r => !(r.participant_id === pid && r.trip_version_id === vid && r.stop_id === stopId));
    },
    listWeighedIn: async vid =>
      s.overall.filter(o => o.trip_version_id === vid)
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .map(o => ({ participant_id: o.participant_id, display_name: s.participants.find(p => p.id === o.participant_id)?.display_name ?? "" })),

    listParticipants: async tripId => s.participants.filter(p => p.trip_id === tripId),
    listVersionFeedback: async vid => ({
      overall: s.overall.filter(o => o.trip_version_id === vid).sort((a, b) => a.created_at.localeCompare(b.created_at)),
      vibes: s.vibes.filter(v => v.trip_version_id === vid),
      stops: s.stopReactions.filter(r => r.trip_version_id === vid),
    }),
    listLinkOpens: async tripId =>
      s.events.filter(e => e.trip_id === tripId && e.name === "link_opened").reverse()
        .map(e => ({ participant_id: e.participant_id ?? null, properties: e.properties ?? {} })),
    getSummary: async (vid, fp) =>
      structuredClone(s.summaries.find(x => x.trip_version_id === vid && x.feedback_fingerprint === fp)?.summary ?? null),
    async saveSummary(vid, fp, summary) {
      if (!s.summaries.some(x => x.trip_version_id === vid && x.feedback_fingerprint === fp)) {
        s.summaries.push({ trip_version_id: vid, feedback_fingerprint: fp, summary: structuredClone(summary) });
      }
    },

    async insertProposal(row) {
      for (const p of s.proposals) if (p.base_version_id === row.base_version_id && p.status === "pending") p.status = "superseded";
      const at = stamp();
      const proposal: RevisionProposalRow = {
        ...structuredClone(row), id: id("proposal"), status: "pending", result_version_id: null, created_at: at, updated_at: at,
      };
      s.proposals.push(proposal);
      return structuredClone(proposal);
    },
    latestProposal: async vid =>
      structuredClone([...s.proposals].reverse().find(p => p.base_version_id === vid) ?? null),
    async updateProposal(pid, patch) {
      const p = s.proposals.find(p => p.id === pid);
      if (p) Object.assign(p, structuredClone(patch), { updated_at: stamp() });
    },

    async insertIdea(row) {
      const at = stamp();
      const idea: InspirationRow = {
        ...structuredClone(row), id: id("idea"), extracted: null, place: null, status: "pending", error: null, created_at: at, updated_at: at,
      };
      s.ideas.push(idea);
      return structuredClone(idea);
    },
    listMyIdeas: async (pid, vid) => structuredClone(s.ideas.filter(i => i.participant_id === pid && i.trip_version_id === vid)),
    listVersionIdeas: async vid => structuredClone(s.ideas.filter(i => i.trip_version_id === vid)),
    async updateIdea(iid, patch) {
      const i = s.ideas.find(i => i.id === iid);
      if (i) Object.assign(i, structuredClone(patch), { updated_at: stamp() });
    },
    async deleteMyIdea(pid, iid) {
      const at = s.ideas.findIndex(i => i.id === iid && i.participant_id === pid);
      if (at < 0) return false;
      s.ideas.splice(at, 1);
      return true;
    },

    getPick: async pid => s.picks.find(p => p.participant_id === pid)?.variant_id ?? null,
    async setPick(pid, tripId, variantId) {
      s.picks = s.picks.filter(p => p.participant_id !== pid);
      if (variantId !== null) s.picks.push({ participant_id: pid, trip_id: tripId, variant_id: variantId });
    },
    listPicks: async tripId =>
      s.picks.filter(p => p.trip_id === tripId).map(({ participant_id, variant_id }) => ({ participant_id, variant_id })),

    async logEvent(event) { s.events.push(structuredClone(event)); },
  };
  return s;
}

/** A minimal renderable itinerary: `days` of named activities and dining. */
export function fixtureItinerary(days: { activities: string[]; dining?: string[]; tags?: string[][] }[], destination = "Lisbon") {
  return {
    summary: { destination, duration: `${days.length} days`, recommendedDates: "", totalBudget: "", highlights: [] },
    budget: { items: [], total: "" },
    flights: { options: [] },
    accommodation: [],
    bookingChecklist: [],
    days: days.map((d, i) => ({
      dayNumber: i + 1,
      title: `Day ${i + 1}`,
      location: destination,
      periods: [{
        label: "Morning",
        activities: d.activities.map((name, j) => ({ name, description: `${name}.`, ...(d.tags?.[j] ? { tags: d.tags[j] } : {}) })),
        ...(d.dining ? { dining: d.dining.map((name, j) => ({ name, description: `${name}.`, isPrimary: j === 0 })) } : {}),
      }],
    })),
  };
}

export function fixtureTrip(overrides: Partial<SavedTripRow> = {}): SavedTripRow {
  return {
    id: "trip-1",
    user_id: "organizer-1",
    title: "Lisbon · Mar 2027",
    preferences: { cities: ["Lisbon"], startDate: "2027-03-03T05:00:00.000Z", endDate: "2027-03-09T05:00:00.000Z", groupSize: 6, departureCity: "Boston", additionalNotes: "private notes" },
    variants: [
      { id: "slow", name: "Slow Lisbon", emoji: "🌿", content: "{}", structuredData: fixtureItinerary([{ activities: ["Belém Tower", "LX Factory"], dining: ["Time Out Market"] }]) },
      { id: "nightlife", name: "Lisbon After Dark", emoji: "🌙", content: "{}", structuredData: fixtureItinerary([{ activities: ["Bairro Alto bars"] }]) },
      { id: "pending", name: "Still writing", emoji: "⏳", content: "" },
    ],
    ...overrides,
  };
}
