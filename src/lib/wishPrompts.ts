// Starting points for someone who knows the feeling they want but not the
// place. Each one carries a constraint, so the planner has something to work
// with even if the traveler adds nothing else.

export const OPEN_WISHES = [
  "Somewhere warm in February, under 6 hours away",
  "First time in Japan, beyond Tokyo",
  "A food city I can explore on foot",
  "A long weekend that feels like a real trip",
  "Surprise me: one week, $1,500 each all in",
  "Big mountains, easy hikes, a good bed at night",
  "Two weeks by train, no rental car",
  "An island that isn't a resort",
  "Five days alone with a stack of books and the sea",
  "Dark skies, hot springs and nowhere to be",
  "Europe in the off season, small towns only",
  "A road trip with a great stop every two hours",
  "Art all day, natural wine all night",
  "A first safari that doesn't cost a fortune",
  "Learn to surf in a week, tacos after",
];

export const GROUP_WISHES = [
  "A girls' weekend for 6: beach, brunch, no early alarms",
  "A family of 5, a week of easy beach days with the kids",
  "8 friends from 3 cities, meeting somewhere in the middle",
  "Three generations, one big house, a pool for the kids",
  "A 40th birthday for 10, one unforgettable dinner",
  "Two couples, one week, wine country without the crowds",
  "A ski trip for 6 where half of us don't ski",
  "4 old friends, a cabin and a lake, 3 nights",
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
