// How many people are travelling, and what that changes about the trip.
// The form asks for a head count only for friends and family; solo and couple
// imply theirs. Every prompt that mentions who is going, or what a stay costs,
// reads these so a group of eight is never planned like a couple.
//
// The size limits and bedroom estimate mirror src/lib/party.ts, which shows
// the traveler the same numbers on the form. Change the two together.

export const GROUP_SIZE_MIN = 2;
export const GROUP_SIZE_MAX = 20;
export const GROUP_SIZE_DEFAULT = 4;

export type Party = {
  kind: 'solo' | 'couple' | 'friends' | 'family';
  size: number;
  /** Bedrooms (or hotel rooms) the group needs, which is what a stay is priced by. */
  bedrooms: number;
};

export function clampGroupSize(groupSize?: number | null): number {
  if (typeof groupSize !== 'number' || !Number.isFinite(groupSize)) return GROUP_SIZE_DEFAULT;
  return Math.min(GROUP_SIZE_MAX, Math.max(GROUP_SIZE_MIN, Math.round(groupSize)));
}

/** Friends pair up. A family shares more: a family of three fits one room,
 *  four or five need two bedrooms, and each two more people add one. */
export function bedroomsFor(kind: 'friends' | 'family', size: number): number {
  if (kind === 'friends') return Math.max(1, Math.ceil(size / 2));
  return Math.max(1, Math.ceil((size - 1) / 2));
}

export function partyFor(travelers?: string, groupSize?: number | null): Party | null {
  switch (travelers) {
    case 'solo': return { kind: 'solo', size: 1, bedrooms: 1 };
    case 'couple': return { kind: 'couple', size: 2, bedrooms: 1 };
    case 'friends':
    case 'family': {
      const size = clampGroupSize(groupSize);
      return { kind: travelers, size, bedrooms: bedroomsFor(travelers, size) };
    }
    default: return null;
  }
}

/** "A group of 6 friends", "A family of 4 with kids", or the plain label. */
export function travelersLabelFor(travelers?: string, groupSize?: number | null): string {
  const party = partyFor(travelers, groupSize);
  if (!party) return 'Not specified';
  switch (party.kind) {
    case 'solo': return 'Solo traveler';
    case 'couple': return 'A couple';
    case 'friends': return `A group of ${party.size} friends`;
    case 'family': return `A family of ${party.size} with kids`;
  }
}

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/**
 * The nightly stay budget. The form asks for an approximate rate per person
 * per night, which is easy to judge whatever the party size; the total for
 * everyone going is stated alongside, since a room or a whole apartment is
 * quoted as one price. `high` is null for the open-ended top band ("$200+").
 */
export function stayBudgetFor(low: number, high: number | null, party: Party | null): string {
  const range = (lo: number, hi: number | null) => hi === null ? `${usd(lo)}+` : `${usd(lo)}-${usd(hi)}`;
  const perPerson = `${range(low, high)} per person per night`;
  if (!party || party.size <= 1) return perPerson;
  const total = range(low * party.size, high === null ? null : high * party.size);
  const whom = party.kind === 'couple' ? 'the two of them' : `all ${party.size}`;
  return `${perPerson} (about ${total}/night for ${whom})`;
}

/**
 * What a planner has to do differently for a group, as prompt lines. Empty for
 * solo, couple and unknown, whose plans need nothing extra.
 */
export function groupPlanningNotes(party: Party | null): string {
  if (!party || (party.kind !== 'friends' && party.kind !== 'family')) return '';
  const { size, bedrooms } = party;
  const who = party.kind === 'friends' ? `${size} friends` : `a family of ${size} with kids`;
  const lines = [
    `This plan is for ${who}. Size everything for ${size} people:`,
    `- Stays must sleep all ${size}: about ${bedrooms} ${bedrooms === 1 ? 'bedroom' : 'bedrooms'}. Favour whole apartments, houses, villas, ${party.kind === 'family' ? 'family rooms and suites' : 'and blocks of rooms in one hotel'} over a single double room. Give pricePerNight as the total for the whole group with the per-person rate in brackets (e.g. "$300–$420 (≈ $50–$70 pp)"), and say in "why" how it sleeps ${size}.`,
    `- Budget: show each line as the total for the whole group, with the per-person figure in its description (e.g. "≈ $X per person"). The stay budget is per person per night, so the stay total is that × ${size}. Flights are priced per person, so the Flights range is the per-person fare × ${size}.`,
    `- Restaurants: a table for ${size} usually needs booking, and some small rooms cannot seat ${size} at all — say which need a reservation and prefer places that take groups.`,
    `- Getting around: ${size} people ${size > 8 ? 'need a minibus, several cars or public transport' : size > 4 ? 'do not fit one taxi or a standard car — plan a van, two cars or public transport' : 'fit one taxi or car'}, and split costs accordingly.`,
    `- Activities and tours: note group or private-tour pricing where it beats per-head tickets, and anything with a group size cap.`,
  ];
  if (party.kind === 'family') {
    lines.push('- Keep the days kid-paced: shorter stretches, a break mid-afternoon, and dinners on the early side.');
  }
  return lines.join('\n');
}
