// The trip as a spreadsheet: which tabs it has and what is in every cell.
//
// The first tab is the schedule, laid out the way people plan trips by hand:
// days across the top, parts of the day down the side, one stop per cell so a
// stop can be dragged to another day. The rest hold what a grid has no room
// for, and a tab with nothing to say is left out.
//
// This only decides the contents. lib/tripSheetFile.ts writes the file, and
// lib/googleSheets.ts puts it in the traveler's Google Drive.

import type { CellObject, Row } from "write-excel-file/browser";
import type { AccommodationLocation, ItineraryActivity, ItineraryData, ItineraryDay, DiningOption } from "@/types/itinerary";
import { withAddedDays } from "./addedDays";
import { organizeAssumptions } from "./assumptions";
import { readTotal } from "./budgetTotals";
import { daySpend, formatSpend } from "./dayFacts";
import { activityKey, diningKey, mainDiningIdx, mealComesFirst } from "./dayRoute";
import { applicableMeta, descriptionFacts, organizeDayNotes, stopRole } from "./dayView";
import { adultsFor, buildStayLinks, dayDates, perRoomFor, stayCardUrl, stayDates } from "./stayLinks";
import { partySize } from "./party";
import { splitStayPrice } from "./stayPrice";
import { restaurantUrl, stopUrl } from "./stopLink";
import { hikeUrl, isHike, isMapUrl, webUrl } from "./trailLink";
import { dateRange } from "./tripDates";

export interface TripSheetPreferences {
  dateFlexibility?: string;
  flexibleDays?: number;
  startDate?: Date | string;
  endDate?: Date | string;
  travelers?: string;
  groupSize?: number;
}

/** Cells that offer a list of answers, in A1 notation ("A3:A12"). */
export interface Dropdown {
  range: string;
  options: string[];
}

export interface SheetTab {
  name: string;
  rows: Row[];
  /** Column widths, in characters. */
  widths: number[];
  frozenRows?: number;
  frozenColumns?: number;
  dropdowns?: Dropdown[];
  /** Header and data of a list that can be filtered, 1-based. */
  filter?: { fromRow: number; toRow: number; columns: number };
  /** Rows whose first cell says "Booked" turn green, 1-based. */
  bookedRows?: { from: number; to: number; columns: number };
}

export interface TripWorkbook {
  title: string;
  tabs: SheetTab[];
}

export const BOOKED = "Booked";
export const TO_BOOK = "To book";
export const BOOKING_STATUSES = [TO_BOOK, BOOKED, "Skip"];

// The app's paper, ink and marigold (docs/design-system.md), as the hex a
// spreadsheet needs.
const INK = "#2A2420";
const MUTED = "#75695F";
const PAPER = "#FBF6EE";
const RULE = "#DDD3C5";
const LINK = "#0E7490";
const MEAL = "#FDF1D6";
/** One per place the trip sleeps, so the grid shows at a glance where you are. */
const PLACE_TINTS = ["#D5E9EC", "#F8DFC4", "#DDE8D3", "#E8DDEC", "#F6E3A9", "#DCE3EF"];

type Style = Omit<CellObject, "value" | "type" | "formula" | "format">;

const boxed: Style = { borderColor: RULE, borderStyle: "thin" };
const body: Style = { ...boxed, wrap: true, alignVertical: "top" };
const label: Style = { ...body, fontWeight: "bold", backgroundColor: PAPER };
const header: Style = { ...boxed, fontWeight: "bold", textColor: "#FFFFFF", backgroundColor: INK, wrap: true, alignVertical: "center" };
const muted: Style = { ...body, textColor: MUTED };
/** Left blank for the traveler to write in. */
const blank: Style = { ...body };

// Cells are typed as text explicitly, so a stop named "=…" or "1/2" stays text.
const text = (value: string | undefined, style: Style = body): CellObject =>
  ({ ...style, value: (value ?? "").trim() || undefined, type: String }) as CellObject;
const number = (value: number | undefined, format: string, style: Style = body): CellObject =>
  ({ ...style, value, type: Number, format }) as CellObject;
const formula = (f: string, format: string, style: Style = body): CellObject =>
  ({ ...style, formula: f, type: Number, format }) as CellObject;
// Spreadsheet dates have no time zone; the library reads a Date as UTC.
const date = (d: Date | undefined, style: Style = body): CellObject =>
  d ? ({ ...style, value: new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())), type: Date, format: "ddd, mmm d", align: "left" }) as CellObject
    : text(undefined, style);

/** Excel refuses to open a file with a longer piece of text in a formula. */
const FORMULA_TEXT_MAX = 255;
const quoted = (s: string) => `"${s.replace(/"/g, '""')}"`;
const link = (url: string | undefined, says: string, style: Style = body): CellObject => {
  if (!url) return text(undefined, style);
  if (url.length > FORMULA_TEXT_MAX) return text(url, { ...style, wrap: false });
  return {
    ...style, formula: `HYPERLINK(${quoted(url)},${quoted(says)})`, value: says, type: String,
    textColor: LINK, textDecoration: { underline: true },
  } as CellObject;
};

const fill = (row: Row, width: number, style: Style = body): Row =>
  [...row, ...Array.from({ length: Math.max(0, width - row.length) }, () => text(undefined, style))];
/** A cell across `span` columns, and the empty places it covers. */
const across = (cell: CellObject, span: number): Row =>
  span > 1 ? [{ ...cell, columnSpan: span }, ...Array.from({ length: span - 1 }, () => null)] : [cell];

const USD = '"$"#,##0';
const columnLetter = (i: number) => String.fromCharCode(65 + i);
const lines = (...parts: (string | undefined | false)[]) => parts.filter(Boolean).join("\n");
const details = (...parts: (string | undefined | false)[]) => parts.filter(Boolean).join(" · ");
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ── The trip, read once for every tab ──────────────────────────────────────

const MEALS: Record<string, string> = { morning: "Breakfast", afternoon: "Lunch", evening: "Dinner" };
const mealName = (period: string) => MEALS[period.toLowerCase()] ?? `${period} meal`;

interface Stop {
  name: string;
  /** What the list tab calls it: "Activity", "Travel", "Lunch". */
  kind: string;
  about: string;
  duration?: string;
  cost?: string;
  map?: string;
  page?: string;
}

interface Part {
  label: string;
  mealFirst: boolean;
  activities: Stop[];
  meal?: Stop;
  /** The other places to eat the plan offered. */
  otherMeals: Stop[];
}

interface Day {
  day: ItineraryDay;
  date?: Date;
  parts: Part[];
  spend?: string;
}

interface Trip {
  title: string;
  when: string;
  days: Day[];
  /** Index into `data.accommodation` of where each night is spent; absent
   *  when the stays don't line up with the days. */
  nights?: (number | undefined)[];
  headCount: number | null;
  /** The trip has its own dates, so stays can be dated. */
  dated: boolean;
  endDate?: Date | string;
}

const about = (description: string | undefined) => {
  const facts = descriptionFacts(description ?? "");
  return { price: facts.price, about: details(facts.text, facts.hoursRange && `Hours: ${facts.hoursRange}`) };
};

function activityStop(a: ItineraryActivity, where: string): Stop {
  const role = stopRole(a);
  const facts = about(a.description);
  const placed = !!(a.coords || a.mapQuery || role === "place");
  const own = webUrl(a.bookingUrl);
  const page = isHike(a) ? hikeUrl(a.bookingUrl, a.name, where) : own && !isMapUrl(own) ? own : undefined;
  return {
    name: a.name,
    kind: role === "place" ? "Activity" : "Travel",
    about: facts.about,
    ...applicableMeta(role, a.duration, a.cost ?? facts.price),
    map: placed ? stopUrl(undefined, a.name, where, a) : undefined,
    page,
  };
}

function mealStop(o: DiningOption, kind: string, where: string): Stop {
  const facts = about(o.description);
  const page = restaurantUrl(o.url, o.name, where, o);
  return {
    name: o.name, kind, about: facts.about, cost: o.priceRange?.trim() || facts.price,
    map: stopUrl(undefined, o.name, where, o),
    page: isMapUrl(page) ? undefined : page,
  };
}

/** Where each night is spent, when the nights add up to the days: one night
 *  fewer than the days, or as many when the last night is counted too. */
function nightsByDay(dayCount: number, stays: AccommodationLocation[]): (number | undefined)[] | undefined {
  if (!stays.length || !stays.every(s => Number.isInteger(s.nights) && s.nights > 0)) return undefined;
  const nights = stays.flatMap((s, i) => Array.from({ length: s.nights }, () => i));
  if (nights.length !== dayCount && nights.length !== dayCount - 1) return undefined;
  return Array.from({ length: dayCount }, (_, d) => nights[d]);
}

function readTrip(data: ItineraryData, prefs: TripSheetPreferences, themeTitle?: string): Trip {
  const hasDates = prefs.dateFlexibility === "strict" && !!prefs.startDate;
  const { endDate } = withAddedDays({ endDate: prefs.endDate }, data);
  const calendar = hasDates ? dayDates(data.days, prefs.startDate, endDate) : data.days.map(() => undefined);
  // Give-or-take dates aren't settled, so the days keep their numbers only,
  // as they do on the page.
  const settled = hasDates && !prefs.flexibleDays;
  const headCount = partySize(prefs.travelers, prefs.groupSize);
  const notes = organizeAssumptions(data);

  const days = data.days.map((day, d): Day => {
    const dayDate = settled ? calendar[d] : undefined;
    if (day.locked) return { day, date: dayDate, parts: [] };
    const dateLabel = dayDate?.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    // Closed when they are planned for: left out here as on the page.
    const { closed } = organizeDayNotes(day, d, notes, { dateLabel });
    const where = [day.location, data.summary.destination].filter(Boolean).join(", ");
    const parts = (day.periods ?? []).map((period, p): Part => {
      const name = mealName(period.label);
      const open = (period.dining ?? []).map((o, i) => ({ o, i })).filter(({ i }) => !closed.has(diningKey(d, p, i)));
      const main = mainDiningIdx(period.dining, i => closed.has(diningKey(d, p, i)));
      const meal = open.find(({ i }) => i === main);
      return {
        label: period.label,
        mealFirst: mealComesFirst(period.label),
        activities: (period.activities ?? [])
          .filter((_, i) => !closed.has(activityKey(d, p, i)))
          .map(a => activityStop(a, where)),
        meal: meal && mealStop(meal.o, name, where),
        otherMeals: open.filter(({ i }) => i !== main).map(({ o }) => mealStop(o, `${name} (other option)`, where)),
      };
    });
    const spend = daySpend(day, d, { skip: closed, headCount });
    return { day, date: dayDate, parts, spend: spend ? formatSpend(spend) : undefined };
  });

  const range = dateRange(calendar, { year: true });
  const flex = prefs.flexibleDays;
  return {
    title: themeTitle?.trim() || data.summary.destination,
    when: range ? `${range}${flex ? ` (± ${flex} day${flex === 1 ? "" : "s"})` : ""}` : data.summary.recommendedDates,
    days,
    nights: nightsByDay(data.days.length, data.accommodation ?? []),
    headCount,
    dated: settled,
    endDate,
  };
}

const mainStay = (stay: AccommodationLocation) => stay.options.find(o => o.isPrimary) ?? stay.options[0];

// ── Schedule ───────────────────────────────────────────────────────────────

/** Up to this many days sit side by side; a longer trip is stacked in blocks,
 *  like the weeks of a calendar, so nobody has to scroll sideways for long. */
const DAYS_ACROSS = 8;
const DAYS_PER_BLOCK = 7;

/** Days split into blocks of nearly equal size, in order. */
export function dayBlocks(count: number): number[][] {
  const blocks = count <= DAYS_ACROSS ? 1 : Math.ceil(count / DAYS_PER_BLOCK);
  const out: number[][] = [];
  let from = 0;
  for (let b = 0; b < blocks; b++) {
    const size = Math.ceil((count - from) / (blocks - b));
    out.push(Array.from({ length: size }, (_, i) => from + i));
    from += size;
  }
  return out.filter(b => b.length > 0);
}

/** One row of the block, days with the same `key` side by side merged. */
function mergedRow<T>(days: T[], key: (d: T) => string | number | undefined, cell: (d: T) => CellObject): Row {
  const row: Row = [];
  for (let i = 0; i < days.length;) {
    let span = 1;
    while (key(days[i]) !== undefined && i + span < days.length && key(days[i + span]) === key(days[i])) span++;
    row.push(...across(cell(days[i]), span));
    i += span;
  }
  return row;
}

const stopCell = (stop: Stop | undefined, style: Style = body): CellObject =>
  text(stop && lines(stop.name, details(stop.duration, stop.cost)), style);

function scheduleTab(data: ItineraryData, trip: Trip): SheetTab {
  const blocks = dayBlocks(trip.days.length);
  const width = 1 + Math.max(1, ...blocks.map(b => b.length));
  const stays = data.accommodation ?? [];
  const who = trip.headCount ? `${trip.headCount} ${trip.headCount === 1 ? "person" : "people"}` : undefined;
  const rows: Row[] = [
    [{ value: trip.title, type: String, fontSize: 18, fontWeight: "bold", textColor: INK } as CellObject],
    [{ value: details(data.summary.destination, trip.when, who), type: String, textColor: MUTED } as CellObject],
  ];

  // A place keeps its colour through the trip, however often it comes back.
  const tints = new Map<string, string>();
  const tint = (place: string) => {
    if (!tints.has(place)) tints.set(place, PLACE_TINTS[tints.size % PLACE_TINTS.length]);
    return tints.get(place)!;
  };
  /** The base a day belongs to: tonight's, or on the last day, last night's. */
  const base = (d: number): string => {
    const stay = trip.nights?.[d] ?? trip.nights?.[d - 1];
    return stay === undefined ? trip.days[d].day.location : stays[stay].location;
  };

  for (const block of blocks) {
    const days = block.map(d => trip.days[d]);
    if (blocks.length > 1) rows.push([]);
    rows.push([
      text(blocks.length > 1 ? `Days ${block[0] + 1}–${block[block.length - 1] + 1}` : "", header),
      ...days.map(({ day, date: on }) => text(lines(
        `Day ${day.dayNumber}`,
        on?.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }),
      ), { ...header, align: "center" })),
    ]);
    rows.push([text("Where", label), ...mergedRow(block, base, d =>
      text(base(d), { ...body, align: "center", alignVertical: "center", fontWeight: "bold", backgroundColor: tint(base(d)) }))]);
    rows.push([text("The plan", label), ...days.map(({ day }) => 
      text(lines(day.title, day.locked && "Unlock the trip to see this day"), { ...body, fontWeight: "bold" }))]);
    if (days.some(({ day }) => day.transitNote?.trim())) {
      rows.push([text("Getting around", label), ...days.map(({ day }) => text(day.transitNote, muted))]);
    }

    // Every part of the day any day in the block has, in the order they come.
    const partLabels = ["Morning", "Afternoon", "Evening"].filter(l => days.some(d => d.parts.some(p => p.label === l)));
    for (const p of days.flatMap(d => d.parts)) if (!partLabels.includes(p.label)) partLabels.push(p.label);
    for (const partLabel of partLabels) {
      const parts = days.map(d => d.parts.find(p => p.label === partLabel));
      const deep = Math.max(0, ...parts.map(p => p?.activities.length ?? 0));
      const acts: Row[] = Array.from({ length: deep }, (_, i) => [
        i === 0 ? { ...text(partLabel, label), ...(deep > 1 ? { rowSpan: deep } : {}) } as CellObject : null,
        ...parts.map(p => stopCell(p?.activities[i])),
      ]);
      const meal: Row[] = parts.some(p => p?.meal)
        ? [[text(mealName(partLabel), { ...label, backgroundColor: MEAL }), ...parts.map(p => stopCell(p?.meal, { ...body, backgroundColor: MEAL }))]]
        : [];
      rows.push(...(mealComesFirst(partLabel) ? [...meal, ...acts] : [...acts, ...meal]));
    }

    if (trip.nights) {
      rows.push([text("Tonight", label), ...mergedRow(block, d => trip.nights![d], d => {
        const at = trip.nights![d];
        if (at === undefined) return text("Head home", { ...muted, align: "center" });
        return text(mainStay(stays[at])?.name ?? stays[at].location, { ...body, align: "center", alignVertical: "center", backgroundColor: tint(stays[at].location) });
      })]);
    }
    if (days.some(d => d.spend)) {
      rows.push([text("Spend per person", label), ...days.map(d => text(d.spend, muted))]);
    }
    rows.push([{ ...text("Notes", label), height: 48 } as CellObject, ...days.map(() => text(undefined, blank))]);
  }

  return {
    name: "Schedule",
    rows,
    widths: [16, ...Array.from({ length: width - 1 }, () => 26)],
    // One block's day names stay in view; with several, each block has its own.
    frozenRows: blocks.length > 1 ? undefined : 3,
    frozenColumns: 1,
  };
}

// ── Day by day ─────────────────────────────────────────────────────────────

function listTab(trip: Trip): SheetTab {
  const dated = trip.days.some(d => d.date);
  const head = ["Day", ...(dated ? ["Date"] : []), "When", "What", "Type", "Details", "How long", "Cost", "Map", "Website or booking"];
  const rows: Row[] = [head.map(h => text(h, header))];
  trip.days.forEach(({ day, date: on, parts }, d) => {
    const shade: Style = d % 2 ? { backgroundColor: PAPER } : {};
    const add = (when: string, stop: Stop, style: Style = body) => {
      const s = { ...style, ...shade };
      rows.push([
        number(day.dayNumber, "0", { ...s, align: "center" }),
        ...(dated ? [date(on, s)] : []),
        text(when, s), text(stop.name, { ...s, ...(style === body ? { fontWeight: "bold" } : {}) }),
        text(stop.kind, s), text(stop.about, s), text(stop.duration, s), text(stop.cost, s),
        link(stop.map, "Map", s), link(stop.page, "Open", s),
      ]);
    };
    for (const part of parts) {
      const meals = () => {
        if (part.meal) add(part.label, part.meal);
        part.otherMeals.forEach(m => add(part.label, m, muted));
      };
      if (part.mealFirst) meals();
      part.activities.forEach(a => add(part.label, a));
      if (!part.mealFirst) meals();
    }
  });
  return {
    name: "Day by day",
    rows,
    widths: [6, ...(dated ? [13] : []), 11, 30, 16, 60, 13, 16, 8, 12],
    frozenRows: 1,
    filter: { fromRow: 1, toRow: rows.length, columns: head.length },
  };
}

// ── Flights & stays ────────────────────────────────────────────────────────

const calendarDate = (iso: string | undefined): Date | undefined => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : undefined;
};

function travelTab(data: ItineraryData, prefs: TripSheetPreferences, trip: Trip): SheetTab | null {
  const stays = data.accommodation ?? [];
  const flights = data.flights && !data.flights.skip ? data.flights.options ?? [] : [];
  if (!stays.length && !flights.length) return null;
  const width = 10;
  const rows: Row[] = [];
  const section = (title: string) => {
    if (rows.length) rows.push([]);
    rows.push([{ value: title, type: String, fontSize: 14, fontWeight: "bold", textColor: INK } as CellObject]);
  };
  const heads = (...names: string[]) => rows.push(fill(names.map(n => text(n, header)), width, header));

  if (stays.length) {
    section("Where you're staying");
    heads("City", "Check in", "Check out", "Nights", "Stay", "Price per night", "Link", "Confirmation #", "Address", "Phone");
    const dates = trip.dated ? stayDates(stays, prefs.startDate, trip.endDate) : stays.map(() => undefined);
    stays.forEach((stay, i) => {
      const main = mainStay(stay);
      for (const option of [...stay.options].sort((a, b) => Number(b === main) - Number(a === main))) {
        const picked = option === main;
        const style = picked ? body : muted;
        const url = stayCardUrl(option, buildStayLinks(option, stay.location, {
          ...dates[i], adults: adultsFor(prefs.travelers, prefs.groupSize), perRoom: perRoomFor(prefs.travelers, prefs.groupSize),
        }));
        const price = splitStayPrice(option.pricePerNight);
        rows.push([
          text(stay.location, picked ? { ...style, fontWeight: "bold" } : style),
          date(calendarDate(dates[i]?.checkin), style), date(calendarDate(dates[i]?.checkout), style),
          number(stay.nights, "0", { ...style, align: "center" }),
          text(picked ? option.name : `Or: ${option.name}`, picked ? { ...style, fontWeight: "bold" } : style),
          text(lines(price.price, price.note), style),
          link(url, "Open", style), text(undefined, blank), text(undefined, blank), text(undefined, blank),
        ]);
      }
    });
  }

  if (flights.length) {
    section("Flights to choose from");
    heads("Route", "Leave", "Return", "Stops", "Flight", "Price", "Link", "Confirmation #", "Flight time", "Notes");
    for (const f of flights) {
      rows.push([
        text(f.route ?? data.summary.destination, { ...body, fontWeight: "bold" }),
        date(calendarDate(data.flights.dates?.outbound)), date(calendarDate(data.flights.dates?.return)),
        text(f.stops), text(f.airline ?? f.description), text(f.price), link(webUrl(f.url), "Open"),
        text(undefined, blank), text(f.duration),
        text(details(f.badge && capital(f.badge), f.departureTime && `Departs ${f.departureTime}`, f.airline && f.description !== f.airline && f.description)),
      ]);
    }
  }
  return { name: "Flights & stays", rows, widths: [20, 13, 13, 10, 34, 20, 8, 18, 28, 26] };
}

// ── To book ────────────────────────────────────────────────────────────────

const PRIORITY = { high: { rank: 0, says: "Book first" }, medium: { rank: 1, says: "Soon" }, low: { rank: 2, says: "No rush" } };

function bookingTab(data: ItineraryData): SheetTab | null {
  const items = [...(data.bookingChecklist ?? [])]
    .sort((a, b) => (PRIORITY[a.priority]?.rank ?? 3) - (PRIORITY[b.priority]?.rank ?? 3));
  if (!items.length) return null;
  const head = ["Status", "What", "When to book", "How urgent", "Est. cost", "Link", "Confirmation #", "Notes"];
  const rows: Row[] = [
    head.map(h => text(h, header)),
    ...items.map((b): Row => [
      text(TO_BOOK), text(b.item, { ...body, fontWeight: "bold" }), text(b.leadTime),
      text(PRIORITY[b.priority]?.says), text(b.estimatedCost), link(webUrl(b.url), "Open"),
      text(undefined, blank), text(undefined, blank),
    ]),
  ];
  const last = rows.length;
  const locked = data.access?.lockedBookingCounts;
  const hidden = locked ? locked.high + locked.medium + locked.low : 0;
  if (hidden) rows.push([null, text(`${hidden} more to book once the trip is unlocked`, { textColor: MUTED, fontStyle: "italic" })]);
  return {
    name: "To book",
    rows,
    widths: [12, 44, 22, 13, 18, 8, 18, 30],
    frozenRows: 1,
    dropdowns: [{ range: `A2:A${last}`, options: BOOKING_STATUSES }],
    bookedRows: { from: 2, to: last, columns: head.length },
  };
}

// ── Budget ─────────────────────────────────────────────────────────────────

function budgetTab(data: ItineraryData, trip: Trip): SheetTab | null {
  const items = data.budget?.items ?? [];
  if (!items.length) return null;
  const perPerson = !!data.budget.perPerson;
  const basis = perPerson ? "per person" : "for everyone";
  const head = ["Category", `Low, ${basis}`, `High, ${basis}`, "What you spent", "Paid by", "Notes"];
  const rows: Row[] = [head.map(h => text(h, header))];
  for (const item of items) {
    const money = readTotal(item.range);
    // An amount that isn't a plain dollar range is kept as the plan wrote it.
    const asWritten = !money ? item.range : money.converted || money.open ? `Planned as ${item.range}` : undefined;
    rows.push([
      text(item.category, { ...body, fontWeight: "bold" }),
      number(money ? Math.round(money.low) : undefined, USD), number(money ? Math.round(money.high) : undefined, USD),
      number(undefined, USD, blank), text(undefined, blank),
      text(details(asWritten, item.description), muted),
    ]);
  }
  const last = rows.length;
  const total: Style = { ...label, topBorderStyle: "medium", topBorderColor: INK };
  const sum = (col: number) => formula(`SUM(${columnLetter(col)}2:${columnLetter(col)}${last})`, USD, total);
  rows.push([text(`Total ${basis}`, total), sum(1), sum(2), sum(3), text(undefined, total), text(undefined, total)]);
  const totalRow = rows.length;

  const people = trip.headCount;
  if (people && people > 1) {
    const peopleRow = totalRow + 1;
    const op = perPerson ? "*" : "/";
    rows.push([text("People (change if it does)", label), number(people, "0", { ...body, align: "right" }), ...fill([], 4)]);
    rows.push([
      text(perPerson ? "Total for everyone" : "Total per person", label),
      formula(`B${totalRow}${op}$B$${peopleRow}`, USD, label), formula(`C${totalRow}${op}$B$${peopleRow}`, USD, label),
      ...fill([], 3),
    ]);
  }
  return { name: "Budget", rows, widths: [26, 18, 18, 16, 14, 56], frozenRows: 1 };
}

// ── Ideas & notes ──────────────────────────────────────────────────────────

function ideasTab(data: ItineraryData): SheetTab | null {
  const ideas = data.alternatives ?? [];
  // Every note, not only the trip-wide ones: the grid has no room for them.
  const { summary, byDay, byPeriod, byStop } = organizeAssumptions(data);
  const placed = [...byDay.values(), ...byPeriod.values(), ...byStop.values()].flat();
  const notes = [
    ...summary.flatMap(g => g.items.map(item => ({ about: g.label, item }))),
    ...placed.map(item => ({ about: "About a stop or day", item })),
  ];
  if (data.summary.weather) notes.unshift({ about: "Weather", item: data.summary.weather });
  if (!ideas.length && !notes.length) return null;
  const rows: Row[] = [];
  if (ideas.length) {
    rows.push(["Also consider", "What it is", "Link"].map(h => text(h, header)));
    for (const idea of ideas) {
      rows.push([text(idea.title, { ...body, fontWeight: "bold" }), text(idea.description), link(webUrl(idea.url), "Open")]);
    }
  }
  if (notes.length) {
    if (rows.length) rows.push([]);
    rows.push([text("Good to know", header), text("", header), text("", header)]);
    for (const n of notes) rows.push([text(n.about, { ...body, fontWeight: "bold" }), text(n.item), text(undefined)]);
  }
  return { name: "Ideas & notes", rows, widths: [32, 90, 10] };
}

/** The whole trip as a workbook. `themeTitle` names it; the destination does without one. */
export function buildTripWorkbook(data: ItineraryData, prefs: TripSheetPreferences = {}, themeTitle?: string): TripWorkbook {
  const trip = readTrip(data, prefs, themeTitle);
  const tabs = [
    scheduleTab(data, trip), listTab(trip), travelTab(data, prefs, trip), bookingTab(data), budgetTab(data, trip), ideasTab(data),
  ].filter((t): t is SheetTab => t !== null);
  const place = data.summary.destination;
  return { title: trip.title.includes(place) ? trip.title : `${trip.title} · ${place}`, tabs };
}
