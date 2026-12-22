// Starting points for someone who knows the feeling they want but not the
// place. Each one carries a constraint, so the planner has something to work
// with even if the traveler adds nothing else. Keep them to about 30 characters,
// so each fits on one line on a phone.

export const OPEN_WISHES = [
  "Warm in February, short flight",
  "Japan, beyond Tokyo",
  "A food city on foot",
  "A long weekend, far from home",
  "Surprise me for $1,500",
  "Big mountains, easy hikes",
  "Two weeks by train",
  "An island, no resorts",
  "Five days, books and the sea",
  "Dark skies and hot springs",
  "Small towns, off season",
  "A road trip with great stops",
  "Art all day, wine all night",
  "A first safari on a budget",
  "Learn to surf in a week",
];

export const GROUP_WISHES = [
  "Girls' weekend for 6, beach",
  "Family of 5, easy beach week",
  "8 friends from 3 cities",
  "Three generations, one house",
  "A 40th birthday for 10",
  "Two couples in wine country",
  "Ski trip, half of us don't ski",
  "4 old friends, a lake cabin",
];

/** The five wishes to show on a given day, by the traveler's own calendar.
 *  Three open ones with two group trips mixed in, so a crew always sees the
 *  app plans for them too. Each list is dealt out in turn, so no wish shows two
 *  days running, and the lists run out on different days, so the same five
 *  only come back together after 20 days. */
export function wishesForDay(date: Date): string[] {
  // Counted from the calendar date, not the clock, so it turns over at local
  // midnight and daylight saving can't skip or repeat a day.
  const day = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
  const deal = (list: string[], count: number) =>
    Array.from({ length: count }, (_, i) => list[(day * count + i) % list.length]);
  const [a, b, c] = deal(OPEN_WISHES, 3);
  const [x, y] = deal(GROUP_WISHES, 2);
  return [a, x, b, y, c];
}
