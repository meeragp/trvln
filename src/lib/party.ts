// The head count for a friends or family trip, and what it means for the stay.
// Mirrors supabase/functions/_shared/party.ts, which writes the same numbers
// into the planner's prompts. Change the two together.

export const GROUP_SIZE_MIN = 2;
export const GROUP_SIZE_MAX = 12;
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

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** The group's nightly stay budget from the per-room band, e.g. "$150–$300".
 *  `high` is null for the open-ended top band. */
export function groupStayRange(low: number, high: number | null, bedrooms: number): string {
  return high === null ? `${usd(low * bedrooms)}+` : `${usd(low * bedrooms)}–${usd(high * bedrooms)}`;
}
