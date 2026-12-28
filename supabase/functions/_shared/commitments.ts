// Dated events the traveler is going to regardless of the plan — a wedding, a
// welcome dinner, a conference, a concert — and the calendar that says which
// day of the trip each one falls on.
//
// The planner used to see only "Fixed dates: <start> to <end>" and the
// traveler's own words. Nothing told it that Day 1 is a Thursday, so a trip
// built around "welcome dinner Aug 19, wedding Aug 20-21" came back with the
// dinner on Day 3 and the wedding on one day only. Which day an event lands on
// is arithmetic, so it is done here, in code, and the plan is corrected after
// the fact if the model still puts an event on the wrong day.

export type CommitmentPeriod = "Morning" | "Afternoon" | "Evening" | "All day";

export interface Commitment {
  /** What it is, in a few words: "Wedding ceremony and reception". */
  name: string;
  /** Every calendar day it occupies, YYYY-MM-DD. */
  dates: string[];
  /** When in the day, if the traveler said or it is obvious (a dinner is Evening). */
  period?: CommitmentPeriod;
  /** Where, if the traveler said. */
  place?: string;
}

export interface CalendarDay {
  dayNumber: number;
  /** YYYY-MM-DD */
  date: string;
  /** "Thursday, August 20" */
  label: string;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const PERIODS: CommitmentPeriod[] = ["Morning", "Afternoon", "Evening", "All day"];
const DAY_MS = 24 * 60 * 60 * 1000;

/** The calendar day a trip date means. The client sends a Date serialized to
 *  JSON: the traveler's local midnight, expressed in UTC — so a traveler in
 *  Sydney picking Aug 19 sends "2026-08-18T14:00:00.000Z". Rounding to the
 *  nearest UTC midnight recovers the day they picked in every time zone within
 *  twelve hours of UTC; a bare YYYY-MM-DD is taken as written. */
export function calendarDay(value: unknown): string | null {
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  if (typeof value === "string" && ISO_DAY.test(value.trim())) return value.trim();
  const ms = new Date(value as string).getTime();
  if (Number.isNaN(ms)) return null;
  return new Date(Math.round(ms / DAY_MS) * DAY_MS).toISOString().slice(0, 10);
}

const toMs = (isoDay: string) => Date.parse(`${isoDay}T00:00:00Z`);

export function dayLabel(isoDay: string): string {
  return new Date(toMs(isoDay)).toLocaleDateString("en-US", {
    weekday: "long", month: "long", day: "numeric", timeZone: "UTC",
  });
}

/** Day 1 … Day `days`, each with its date, starting on `startDate`. Empty when
 *  the trip has no start date. */
export function tripCalendar(startDate: unknown, days: number): CalendarDay[] {
  const start = calendarDay(startDate);
  if (!start || !Number.isFinite(days) || days < 1) return [];
  const startMs = toMs(start);
  return Array.from({ length: Math.min(Math.floor(days), 60) }, (_, i) => {
    const date = new Date(startMs + i * DAY_MS).toISOString().slice(0, 10);
    return { dayNumber: i + 1, date, label: dayLabel(date) };
  });
}

/** Days from `startDate` to `endDate`, both included; 0 when either is
 *  missing or the end is before the start. */
export function tripDayCount(startDate: unknown, endDate: unknown): number {
  const start = calendarDay(startDate);
  const end = calendarDay(endDate);
  if (!start || !end) return 0;
  const days = Math.round((toMs(end) - toMs(start)) / DAY_MS) + 1;
  return days > 0 ? days : 0;
}

/** Shape what the request reading returned. Anything malformed is dropped:
 *  a commitment with no valid date cannot be placed and is worse than none. */
export function parseCommitments(v: unknown): Commitment[] {
  if (!Array.isArray(v)) return [];
  const out: Commitment[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const name = typeof o.name === "string" ? o.name.trim().slice(0, 120) : "";
    const dates = (Array.isArray(o.dates) ? o.dates : [])
      .map(d => (typeof d === "string" ? d.trim() : ""))
      .filter(d => ISO_DAY.test(d) && !Number.isNaN(toMs(d)));
    if (!name || dates.length === 0) continue;
    const period = PERIODS.find(p => p.toLowerCase() === String(o.period ?? "").trim().toLowerCase());
    const place = typeof o.place === "string" && o.place.trim() ? o.place.trim().slice(0, 120) : undefined;
    out.push({ name, dates: [...new Set(dates)].sort().slice(0, 7), ...(period ? { period } : {}), ...(place ? { place } : {}) });
    if (out.length >= 8) break;
  }
  return out;
}

const describe = (c: Commitment) =>
  `${c.name}${c.period && c.period !== "All day" ? ` (${c.period.toLowerCase()})` : ""}${c.place ? ` at ${c.place}` : ""}`;

/** Which commitments fall on which day of the calendar, and which fall
 *  outside it. */
export function placeCommitments(commitments: Commitment[], calendar: CalendarDay[]) {
  const byDay = new Map<number, Commitment[]>();
  const outside: { commitment: Commitment; date: string }[] = [];
  for (const c of commitments) {
    for (const date of c.dates) {
      const day = calendar.find(d => d.date === date);
      if (day) byDay.set(day.dayNumber, [...(byDay.get(day.dayNumber) ?? []), c]);
      else outside.push({ commitment: c, date });
    }
  }
  return { byDay, outside };
}

/** The block every pass reads: the date of each day, and the events that are
 *  fixed to them. Empty when there is nothing to say. `minDays` is how many
 *  days the trip has at least — events past it are only on the calendar if
 *  the planner chooses a longer trip, and the planner is told so. */
export function calendarBlock(calendar: CalendarDay[], commitments: Commitment[], minDays = calendar.length): string {
  if (calendar.length === 0 && commitments.length === 0) return "";
  const { byDay, outside } = placeCommitments(commitments, calendar);
  const lines: string[] = [];
  if (calendar.length) {
    lines.push(`**TRIP CALENDAR** — Day 1 is ${calendar[0].label}. Each day of the trip falls on this date:`);
    for (const d of calendar) {
      const events = byDay.get(d.dayNumber) ?? [];
      const optional = d.dayNumber > minDays ? " (only if the trip runs this long)" : "";
      lines.push(`- Day ${d.dayNumber}: ${d.label}${optional}${events.length ? ` — FIXED: ${events.map(describe).join("; ")}` : ""}`);
    }
  }
  if (commitments.length) {
    lines.push("");
    lines.push("**FIXED EVENTS — the reason for this trip, not suggestions.** The traveler is attending these on these dates:");
    for (const c of commitments) {
      lines.push(`- ${describe(c)}: ${c.dates.map(dayLabel).join(", ")}`);
    }
    lines.push(
      "Every fixed event goes on the day whose date it falls on — every one of its days, if it spans several — named as that day's first anchor and reflected in the day's title. Nothing is moved, merged into another day, or dropped. Plan the rest of an event day around it: lighter, close to where it happens, nothing that leaves the traveler tired, sunburnt or late (no long hike or big outing before a wedding). A meal that is part of an event is already taken care of — leave that dining period empty. The free days before and after are where the trip's own highlights go. When those days are spent somewhere else, even in another country, plan the journey to the event so the traveler arrives no later than the day before it, and flies home from wherever the trip ends.",
    );
  }
  if (outside.length && calendar.length) {
    const dates = [...new Set(outside.map(o => o.date))].sort();
    lines.push(
      `${dates.map(dayLabel).join(", ")} ${dates.length > 1 ? "fall" : "falls"} outside the trip's dates, so ${outside.map(o => o.commitment.name).filter((n, i, a) => a.indexOf(n) === i).join(" and ")} cannot be placed on a day. Say so in a note.`,
    );
  }
  return lines.join("\n");
}

// ── Correcting the plan ─────────────────────────────────────────────────────

export interface CommitmentPlanDay {
  title?: string;
  anchors?: string[];
  dining?: Record<string, unknown>;
}

const GENERIC = new Set([
  "the", "and", "for", "with", "from", "into", "near", "via", "day", "one", "two", "three",
  "part", "first", "second", "final", "last", "event", "events", "morning", "afternoon", "evening",
]);

const tokens = (s: string) =>
  new Set(
    s.split(",")[0].toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9\s]/g, " ").split(/\s+/)
      .filter(w => w.length > 2 && !GENERIC.has(w)),
  );

/** An anchor is this commitment when it shares a distinctive word with it:
 *  "Wedding day one" is the "Wedding ceremony and reception". */
const isCommitment = (anchor: string, c: Commitment) => {
  const a = tokens(anchor);
  for (const t of tokens(c.name)) if (a.has(t)) return true;
  return false;
};

const MEAL = /\b(dinner|lunch|brunch|breakfast|supper|banquet|reception|feast|bbq|barbecue)\b/i;
const MEAL_PERIOD: Record<string, CommitmentPeriod> = {
  breakfast: "Morning", brunch: "Morning", lunch: "Afternoon",
};

/** The dining period an event's meal takes, if it includes one. */
function mealPeriod(c: Commitment): "Morning" | "Afternoon" | "Evening" | null {
  const m = c.name.match(MEAL);
  if (!m) return null;
  const p = c.period && c.period !== "All day" ? c.period : MEAL_PERIOD[m[1].toLowerCase()] ?? "Evening";
  return p as "Morning" | "Afternoon" | "Evening";
}

/** Whether `anchor` on the day at `dayIndex` is a commitment that falls on
 *  that day — for dedupeAnchors, which must not take a multi-day event off
 *  its later days. */
export function commitmentKeeper(commitments: Commitment[], calendar: CalendarDay[]) {
  const { byDay } = placeCommitments(commitments, calendar);
  return (dayIndex: number, anchor: string) => (byDay.get(dayIndex + 1) ?? []).some(c => isCommitment(anchor, c));
}

/** Put every commitment on the day it falls on, whatever the plan did with it.
 *  Mutates `days`: a commitment missing from its day becomes that day's first
 *  anchor; an anchor that is a commitment, on a day the commitment is not on,
 *  is removed; the dining period an event's own meal covers is emptied.
 *  Returns findings for the day writers, each naming only its own day so
 *  findingsForDays routes it there and nowhere else. */
export function pinCommitments(days: CommitmentPlanDay[], commitments: Commitment[], calendar: CalendarDay[]): string[] {
  if (commitments.length === 0 || calendar.length === 0) return [];
  const { byDay } = placeCommitments(commitments, calendar);
  const findings: string[] = [];

  days.forEach((day, i) => {
    const dayNumber = i + 1;
    const here = byDay.get(dayNumber) ?? [];
    const anchors = Array.isArray(day.anchors) ? day.anchors.filter(a => typeof a === "string") : [];

    // Commitments placed on the wrong day.
    const misplaced = anchors.filter(a => commitments.some(c => !here.includes(c) && isCommitment(a, c) && !here.some(h => isCommitment(a, h))));
    let kept = anchors.filter(a => !misplaced.includes(a));

    const added: Commitment[] = [];
    for (const c of here) {
      if (!kept.some(a => isCommitment(a, c))) {
        kept = [describe(c), ...kept];
        added.push(c);
      }
      const period = mealPeriod(c);
      if (period && day.dining && typeof day.dining === "object" && period in day.dining) {
        day.dining = { ...day.dining, [period]: [] };
      }
    }
    if (misplaced.length || added.length) day.anchors = kept;

    const date = calendar[i]?.label;
    if (here.length) {
      const names = here.map(describe).join(" and ");
      const titleMissing = !here.some(c => isCommitment(day.title ?? "", c));
      findings.push(
        `Day ${dayNumber}${date ? ` (${date})` : ""}: the traveler is attending ${names} — a fixed event, not a suggestion. ` +
        `It is this day's centerpiece: give it its own activity in the right period, keep everything else short, easy and close to it, and leave the event's meal to the event. ` +
        `Drop any other anchor that does not fit around it — a long hike, a big outing, anything far away.` +
        (titleMissing ? " Retitle the day so it names the event." : ""),
      );
    } else if (misplaced.length) {
      const list = misplaced.map(a => `"${a}"`).join(" and ");
      findings.push(
        `Day ${dayNumber}${date ? ` (${date})` : ""}: ${list} ${misplaced.length > 1 ? "do" : "does"} not happen on this date — leave ${misplaced.length > 1 ? "them" : "it"} out, ` +
        `give the time to something new nearby, and retitle the day if its title names ${misplaced.length > 1 ? "them" : "it"}.`,
      );
    }
  });
  return findings;
}
