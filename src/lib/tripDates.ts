// How a trip's dates are written on the overview, once the traveler has given
// them: "May 7–22, 2027" for the trip, "May 8–11" for one stay.

const valid = (d: Date | undefined): d is Date => !!d && !Number.isNaN(d.getTime());
const monthDay = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** The dates from the first dated day to the last; empty when none is dated. */
export function dateRange(dates: (Date | undefined)[], { year = false }: { year?: boolean } = {}): string {
  const known = dates.filter(valid);
  if (known.length === 0) return "";
  const from = known[0];
  const to = known[known.length - 1];
  const end = year ? `, ${to.getFullYear()}` : "";
  if (from.toDateString() === to.toDateString()) return `${monthDay(from)}${end}`;
  if (from.getFullYear() !== to.getFullYear()) {
    return `${monthDay(from)}${year ? `, ${from.getFullYear()}` : ""} – ${monthDay(to)}${end}`;
  }
  return from.getMonth() === to.getMonth()
    ? `${monthDay(from)}–${to.getDate()}${end}`
    : `${monthDay(from)} – ${monthDay(to)}${end}`;
}
