// How many are going, the bedrooms a group needs, and what the per-person
// stay rate comes to for all of them.
// Mirrors supabase/functions/_shared/party.ts, which writes the same numbers
// into the planner's prompts. Change the two together.

export const GROUP_SIZE_MIN = 2;
export const GROUP_SIZE_MAX = 20;
export const GROUP_SIZE_DEFAULT = 4;

export const isGroupTrip = (travelers?: string): travelers is 'friends' | 'family' =>
  travelers === 'friends' || travelers === 'family';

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

/** Everyone going: 1 solo, 2 for a couple, the head count for a group, or
 *  null when who is going has not been said. */
export function partySize(travelers?: string, groupSize?: number | null): number | null {
  if (travelers === 'solo') return 1;
  if (travelers === 'couple') return 2;
  if (isGroupTrip(travelers)) return clampGroupSize(groupSize);
  return null;
}

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** The per-person nightly rate for everyone, e.g. "$300–$600". `high` is
 *  null for the open-ended top band. */
export function stayTotalRange(low: number, high: number | null, people: number): string {
  return high === null ? `${usd(low * people)}+` : `${usd(low * people)}–${usd(high * people)}`;
}
