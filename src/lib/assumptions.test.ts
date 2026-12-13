import { describe, expect, it } from "vitest";
import type { ItineraryDay } from "@/types/itinerary";
import {
  activityNoteKey, classifyAssumption, dedupeAssumptions, diningNoteKey, groupAssumptions,
  isInternalNote, namedPlaces, organizeAssumptions, periodNoteKey,
  priceOnly, splitSentences, withoutDayLabel, withoutLogistics, coveredByBooking,
} from "./assumptions";

// A real Lake Tahoe trip's summary.assumptions, as generated.
const TAHOE = [
  "Emerald Bay State Park parking is limited and fills early in summer; plan to arrive before 9 a.m. or use the seasonal shuttle ($5 one way / $10 round trip, June 26–September 7, 2026 per published schedule — confirm with California State Parks before travel).",
  "Vikingsholm tours run daily May 23 through September 30 at $18 per adult per the operator's published schedule; this should be confirmed directly as dates and fees are date-sensitive.",
  "Tallac Historic Site and Taylor Creek Visitor Center are listed by the U.S. Forest Service as opening June 5, but that date can change with weather, staffing, and conditions — verify at fs.usda.gov before Day 4.",
  "Desolation Wilderness (Meeks Bay Trail) requires a wilderness permit for overnight trips; daytime permits are generally self-issued at the trailhead but rules should be confirmed with the Lake Tahoe Basin Management Unit before Day 6.",
  "The Christy Hill reservation on Day 4 should be booked several days in advance, and earlier for a Friday or Saturday table.",
  "Jake's on the Lake, Wolfdale's, and Sunnyside showed conflicting open/closed indicators in the research and have been excluded; the itinerary uses only establishments with clear current operating evidence.",
  "Wildfire smoke, thunderstorms, and high winds can cancel or shorten any outdoor activity with little notice; the Day 7 departure drive to RNO (45–75 minutes) should allow buffer time for road conditions.",
  "Accommodation rates at Al Tahoe/Bijou and downtown Tahoe City may exceed the $170–$220 nightly target on summer weekends and holidays; midweek shoulder-season bookings are most likely to fall within budget.",
  "The Meeks Bay Trail portion of Day 6 passes through Desolation Wilderness, which may require chain controls or early closures outside summer; check trail and road conditions at the Forest Service the morning of.",
  "Park Tahoe parking lots along SR-28, including Chimney Beach and Secret Cove, close from 10 p.m. to 6 a.m. and are subject to seasonal closure notices; America the Beautiful passes are not accepted at Park Tahoe lots.",
  "The dinner restaurant research for Tahoe City is thin on confirmed current options at the lower price range. River Grill and Christy Hill are both sourced but represent the upper end of the casual-romantic target; one mid-week dinner should be a picnic or in-room meal to balance the budget.",
  "The Dinner period on Day 7 is left empty because the traveler departs that evening and should eat at the airport or pack food for the drive to RNO rather than committing to a Tahoe City restaurant they may not reach.",
  "Taylor Creek Visitor Center and Tallac Historic Site have a Forest Service opening date of June 5, subject to change with weather and staffing — confirm before Day 4.",
  "Emerald Bay parking fills early on summer weekends; plan to arrive before 9 a.m. or use the seasonal shuttle ($10 round trip, June 26–September 7, 2026 per published schedule). Day 2 is built around being there early.",
];

describe("dedupeAssumptions", () => {
  it("drops restatements of the same caveat and keeps the fuller one", () => {
    const out = dedupeAssumptions(TAHOE);
    expect(out).toHaveLength(12);
    expect(out.filter(a => a.includes("Emerald Bay"))).toEqual([TAHOE[0]]);
    expect(out.filter(a => a.includes("Taylor Creek"))).toEqual([TAHOE[2]]);
  });

  it("keeps distinct caveats that share a place name", () => {
    expect(dedupeAssumptions([TAHOE[3], TAHOE[8]])).toHaveLength(2);
  });

  it("keeps templated notes that differ in their places or numbers", () => {
    const lisbon = "Lisbon: we moved a suggested stay away from Intendente (reports of bag theft) — book in a safer area rather than going back to it.";
    const porto = "Porto: we moved a suggested stay away from Ribeira (late-night noise) — book in a safer area rather than going back to it.";
    expect(dedupeAssumptions([lisbon, porto])).toEqual([lisbon, porto]);
    const day4 = "Day 4 could not be generated — regenerate the itinerary to fill it in.";
    const day6 = "Day 6 could not be generated — regenerate the itinerary to fill it in.";
    expect(dedupeAssumptions([day4, day6])).toEqual([day4, day6]);
  });

  it("ignores blanks", () => {
    expect(dedupeAssumptions(["", "  ", "Traveling as a pair"])).toEqual(["Traveling as a pair"]);
  });
});

describe("isInternalNote", () => {
  it("flags notes about the research rather than the trip", () => {
    expect(isInternalNote(TAHOE[5])).toBe(true);
    expect(isInternalNote(TAHOE[10])).toBe(true);
    expect(TAHOE.filter(isInternalNote)).toHaveLength(2);
  });

  it("keeps traveler notes that only sound like it", () => {
    expect(isInternalNote("Tolls were excluded from the budget; expect about $20 a day.")).toBe(false);
    expect(isInternalNote("Day 3: the Rubicon Trail is thin on shade, so start early.")).toBe(false);
    expect(isInternalNote("No 2026 prices were published at the time of research; confirm rates directly.")).toBe(false);
  });
});

describe("groupAssumptions", () => {
  it("drops internal notes and sorts the rest into actionable groups", () => {
    const groups = groupAssumptions(TAHOE);
    const ids = (id: string) => groups.find(g => g.id === id)?.items ?? [];
    expect(groups.map(g => g.id)).toEqual(["check", "book", "conditions", "costs", "notes"]);
    expect(ids("check")).toEqual([TAHOE[0], TAHOE[1], TAHOE[2], TAHOE[3], TAHOE[8]]);
    expect(ids("book")).toEqual([TAHOE[4]]);
    expect(ids("conditions")).toEqual([TAHOE[6], TAHOE[9]]);
    expect(ids("costs")).toEqual([TAHOE[7]]);
    expect(ids("notes")).toEqual([TAHOE[11]]);
  });

  it("returns nothing for a missing list", () => {
    expect(groupAssumptions(undefined)).toEqual([]);
    expect(groupAssumptions([])).toEqual([]);
  });

  it("puts generation failures under things to check", () => {
    expect(classifyAssumption("Days 3, 4 could not be generated — regenerate the itinerary to fill them in.")).toBe("check");
  });

  it("falls back to good-to-know", () => {
    expect(groupAssumptions(["Traveling as a pair"])).toEqual([
      { id: "notes", label: "Good to know", items: ["Traveling as a pair"] },
    ]);
  });
});

describe("namedPlaces", () => {
  it("finds place names and their shorter prefixes", () => {
    const names = namedPlaces(TAHOE[2]);
    expect(names).toContain("Taylor Creek");
    expect(names).toContain("Tallac Historic Site");
    expect(names).not.toContain("Day");
  });

  it("drops a leading article and keeps one-word names", () => {
    expect(namedPlaces(TAHOE[4])).toContain("Christy Hill");
    expect(namedPlaces("Tours of Vikingsholm run daily.")).toContain("Vikingsholm");
  });

  it("does not end a sentence at an abbreviation", () => {
    const names = namedPlaces("Trailhead parking at Emerald Bay, D.L. Bliss, and Mt. Tallac fills by 8 a.m. Plan ahead.");
    expect(names).toContain("D.L Bliss");
    expect(names).toContain("Mt Tallac");
    expect(names).not.toContain("Plan");
  });

  it("matches a stop whose name has an abbreviation", () => {
    const note = "Day 1: D.L. Bliss parking fills by 8 a.m., so arrive early.";
    const o = organizeAssumptions({
      summary: { destination: "Lake Tahoe", duration: "", recommendedDates: "", totalBudget: "", highlights: [], assumptions: [note] },
      days: [day(1, "West Shore", [{ label: "Morning", activities: [act("Lighthouse Trail"), act("D.L. Bliss State Park beach")] }])],
    });
    expect(o.byStop.get(activityNoteKey(0, 0, 1))).toEqual([note]);
  });

  it("does not take a sentence's capitalised first word for a place", () => {
    expect(namedPlaces(TAHOE[1])).not.toContain("Vikingsholm");
    expect(namedPlaces("Kayak rentals sell out. Parking fills early.")).toEqual([]);
  });
});

const day = (dayNumber: number, location: string, periods: ItineraryDay["periods"]): ItineraryDay => ({
  dayNumber, title: `Day ${dayNumber}`, location, periods,
});
const act = (name: string, mapQuery?: string) => ({ name, mapQuery, description: "" });

const DAYS: ItineraryDay[] = [
  day(1, "Tahoe City", [
    { label: "Evening", activities: [act("Commons Beach sunset")], dining: [{ name: "River Grill", description: "" }] },
  ]),
  day(2, "Emerald Bay", [
    { label: "Morning", activities: [act("Emerald Bay State Park & Vikingsholm", "Vikingsholm, Emerald Bay")] },
  ]),
  day(3, "Tahoe City", [{ label: "Morning", activities: [act("Truckee River float")] }]),
  day(4, "South Lake Tahoe", [
    { label: "Morning", activities: [act("Kayak at Pope Beach"), act("Tallac Historic Site")] },
    { label: "Evening", activities: [], dining: [{ name: "Christy Hill", description: "" }] },
  ]),
  day(5, "East Shore", [{ label: "Afternoon", activities: [act("Chimney Beach to Secret Cove")] }]),
  day(6, "West Shore", [{ label: "Morning", activities: [act("Meeks Bay Trail to Lake Genevieve")] }]),
  day(7, "Tahoe City", [
    { label: "Morning", activities: [act("Lakeside breakfast walk")] },
    { label: "Evening", activities: [act("Drive to Reno-Tahoe Airport")] },
  ]),
];

describe("organizeAssumptions", () => {
  const out = organizeAssumptions({
    summary: { destination: "Lake Tahoe", duration: "7 days", recommendedDates: "", totalBudget: "", highlights: [], assumptions: TAHOE },
    days: DAYS,
  });

  it("puts a note about one stop on that stop", () => {
    expect(out.byStop.get(activityNoteKey(1, 0, 0))).toEqual([TAHOE[0]]);
    expect(out.byStop.get(activityNoteKey(3, 0, 1))).toEqual([TAHOE[2]]);
    expect(out.byStop.get(diningNoteKey(3, 1, 0))).toEqual([TAHOE[4]]);
    expect(out.byStop.get(activityNoteKey(4, 0, 0))).toEqual([TAHOE[9]]);
    expect(out.byStop.get(activityNoteKey(5, 0, 0))).toEqual([TAHOE[3], TAHOE[8]]);
  });

  it("puts a note about one meal of one day on that part of the day", () => {
    expect(out.byPeriod.get(periodNoteKey(6, 1))).toEqual([TAHOE[11]]);
  });

  it("keeps trip-wide notes in the summary and drops internal ones", () => {
    expect(out.summary).toEqual([
      // Named only by its first word, which could be any capitalised word.
      { id: "check", label: "Check before you go", items: [TAHOE[1]] },
      { id: "conditions", label: "Weather, parking & access", items: [TAHOE[6]] },
      { id: "costs", label: "Costs", items: [TAHOE[7]] },
    ]);
    expect(out.placedDays).toEqual([1, 3, 4, 5, 6]);
  });

  it("puts a day note on the day when no stop or meal is named", () => {
    const o = organizeAssumptions({
      summary: { destination: "Lake Tahoe", duration: "", recommendedDates: "", totalBudget: "", highlights: [], assumptions: ["Day 3 starts late so the river outfitter has opened."] },
      days: DAYS,
    });
    expect(o.byDay.get(2)).toEqual(["Day 3 starts late so the river outfitter has opened."]);
    expect(o.summary).toEqual([]);
  });

  it("leaves a note about several days in the summary", () => {
    const note = "July parking at Emerald Bay fills early; leave your base by 7:30 a.m. on Days 2, 3, and 4.";
    const o = organizeAssumptions({
      summary: { destination: "Lake Tahoe", duration: "", recommendedDates: "", totalBudget: "", highlights: [], assumptions: [note] },
      days: DAYS,
    });
    expect(o.byStop.size + o.byDay.size + o.byPeriod.size).toBe(0);
    expect(o.summary[0].items).toEqual([note]);
  });

  it("leaves a note naming two days in the summary, even when one is locked", () => {
    const note = "Day 2 and Day 5: park fees are about $10 at Emerald Bay State Park; verify before you go.";
    const o = organizeAssumptions({
      summary: { destination: "Lake Tahoe", duration: "", recommendedDates: "", totalBudget: "", highlights: [], assumptions: [note] },
      days: DAYS.map(d => d.dayNumber === 5 ? { ...d, periods: [], locked: true } : d),
    });
    expect(o.byStop.size + o.byDay.size + o.byPeriod.size).toBe(0);
    expect(o.summary[0].items).toEqual([note]);
  });

  it("treats the word after a 'Day 3:' label as a sentence start", () => {
    expect(namedPlaces("Day 3: Kayak rentals sell out early.")).not.toContain("Kayak");
    expect(namedPlaces("Whole trip: Wildfire smoke can close Sand Harbor.")).toContain("Sand Harbor");
    // A label that is itself a place is still a place.
    expect(namedPlaces("Emerald Bay: parking fills by 9 a.m.")).toContain("Emerald Bay");
  });

  it("does not pin a note to a stop by its capitalised first word", () => {
    const o = organizeAssumptions({
      summary: { destination: "Lake Tahoe", duration: "", recommendedDates: "", totalBudget: "", highlights: [], assumptions: ["Kayak rentals sell out on July weekends at most beaches."] },
      days: DAYS,
    });
    expect(o.byStop.size).toBe(0);
  });

  it("leaves a note in the summary when the stop it names is on several days", () => {
    const days = [DAYS[1], { ...DAYS[2], periods: [{ label: "Morning", activities: [act("Kayak Emerald Bay State Park")] }] }];
    const o = organizeAssumptions({
      summary: { destination: "Lake Tahoe", duration: "", recommendedDates: "", totalBudget: "", highlights: [], assumptions: [TAHOE[0]] },
      days,
    });
    expect(o.byStop.size).toBe(0);
    expect(o.summary[0].items).toEqual([TAHOE[0]]);
  });
});

// The Jardín Etnobotánico card from a real Oaxaca trip: the description,
// the price and the note all said "book or confirm".
const GARDEN = "A guided walk through the walled botanical garden behind the Santo Domingo complex, showcasing Oaxacan agave, copal, and medicinal plants that connect directly to the mezcal and market culture you'll spend the week in. Access is by guided tour only — book or confirm your slot through the garden's ticket office before showing up; the research flags that advance coordination has historically been needed.";

describe("splitSentences", () => {
  it("splits after a short last word but not after an abbreviation", () => {
    expect(splitSentences(GARDEN)).toHaveLength(2);
    expect(splitSentences("Park at D.L. Bliss by 8 a.m. Then walk. Mt. Tallac is next.")).toEqual([
      "Park at D.L. Bliss by 8 a.m. Then walk.", "Mt. Tallac is next.",
    ]);
  });
});

describe("showing a note on its stop", () => {
  it("keeps the description's first sentence and drops its booking sentence", () => {
    expect(withoutLogistics(GARDEN)).toBe(splitSentences(GARDEN)[0]);
  });

  it("keeps sentences that are about the visit", () => {
    const d = "A two-hour paddle along the cliffs. The water is calmest before 10 a.m.";
    expect(withoutLogistics(d)).toBe(d);
    expect(withoutLogistics("Book ahead: it is the best table in town.")).toBe("Book ahead: it is the best table in town.");
  });

  it("trims advice off a price but keeps ranges whole", () => {
    expect(priceOnly("~MXN 100–150/person; confirm current fee at the gate")).toBe("~MXN 100–150/person");
    expect(priceOnly("$10 per vehicle (verify at the kiosk)")).toBe("$10 per vehicle");
    expect(priceOnly("$25–$60 per hour")).toBe("$25–$60 per hour");
    expect(priceOnly("$15; cash only")).toBe("$15; cash only");
  });

  it("drops the day label a note does not need on its own day", () => {
    expect(withoutDayLabel("Day 3: rent a kayak early.")).toBe("Rent a kayak early.");
    expect(withoutDayLabel("Day 3 and Day 6: water is cold.")).toBe("Water is cold.");
    expect(withoutDayLabel("Whole trip: smoke can close trails.")).toBe("Whole trip: smoke can close trails.");
  });

  it("keys a meal note to the restaurant it names", () => {
    const note = "Day 1: Antica Forma takes no reservations; arrive before 7 p.m.";
    const o = organizeAssumptions({
      summary: { destination: "Moab", duration: "", recommendedDates: "", totalBudget: "", highlights: [], assumptions: [note] },
      days: [day(1, "Moab", [{ label: "Evening", activities: [act("Sunset walk")], dining: [
        { name: "Desert Bistro", description: "" }, { name: "Antica Forma", description: "" },
      ] }])],
    });
    expect(o.byStop.get(diningNoteKey(0, 0, 1))).toEqual([note]);
  });
});

// The Bookings tab of the second live Lake Tahoe trip.
const TAHOE_BOOKINGS = [
  { item: "Hotel Azure, South Lake Tahoe (4 nights, Days 1-4)" },
  { item: "Tahoe City Inn, Tahoe City (3 nights, Days 5-7)" },
  { item: "Sand Harbor vehicle entry reservation (Day 6)" },
  { item: "Flights SFO to RNO (United nonstop)" },
  { item: "Rental car at Reno-Tahoe Airport (RNO)" },
];
const TAHOE_AREAS = new Set(["lake", "tahoe", "south", "city"]);

describe("coveredByBooking", () => {
  it("drops notes that repeat a Bookings item", () => {
    expect(coveredByBooking("Day 6: Reserve Sand Harbor vehicle entry for the 8 to 10:30 a.m. window or take the East Shore Express shuttle; verify both with Nevada State Parks before you go.", TAHOE_BOOKINGS, TAHOE_AREAS)).toBe(true);
    expect(coveredByBooking("Day 1: Fly SFO to RNO and rent a car at the airport; a car is needed for trailheads, beaches and the move between shores.", TAHOE_BOOKINGS, TAHOE_AREAS)).toBe(true);
  });

  it("keeps notes that only share a place or a topic with one", () => {
    for (const note of [
      "Day 3 and Day 6: Park fees are about $10 per vehicle at D.L. Bliss and Emerald Bay, and $10 to $15 at Sand Harbor. Chimney Beach is reported at $12. These come from tourism sources, so verify before you go.",
      "Lodging: July hotel rates in the budget range of $170 to $220 a night are tight, so expect midweek dates to be the only way to hit that target and some nights to run higher. Hotels beat whole rentals for two people on this budget.",
      "South Lake Tahoe's July rates regularly exceed the $170–$220/night target — book the earliest available refundable rate and monitor for midweek drops.",
      "Day 3: Rent a kayak from a local outfitter near Lester Beach and paddle self-guided; confirm availability and arrive early because D.L. Bliss parking fills.",
    ]) expect(coveredByBooking(note, TAHOE_BOOKINGS, TAHOE_AREAS)).toBe(false);
  });

  // The first live trip's Bookings had "Sand Harbor timed-entry reservation
  // (Day 7 kayak morning)"; these two notes are not that booking.
  it("keeps a different booking at the same place, and a passing mention", () => {
    const bookings = [{ item: "Sand Harbor timed-entry reservation (Day 7 kayak morning)" }];
    expect(coveredByBooking("Day 7: Kayak rentals at Sand Harbor are operated by Clearly Tahoe Rentals — no 2026 prices were published at the time of research; confirm rates and availability directly with them and reserve as soon as possible for July.", bookings, TAHOE_AREAS)).toBe(false);
    expect(coveredByBooking("Day 4: Sand Harbor parking can fill by 9 a.m. on summer weekends — the day is anchored at Chimney Beach and Secret Cove instead, which are quieter and free. If you want Sand Harbor, arrive at opening time and confirm Nevada State Parks' 2026 timed-entry reservation window before you go.", bookings, TAHOE_AREAS)).toBe(false);
    expect(coveredByBooking("Day 7: Reserve the Sand Harbor timed entry the day slots open.", bookings, TAHOE_AREAS)).toBe(true);
  });

  it("needs the note to ask for a booking", () => {
    expect(coveredByBooking("Sand Harbor vehicle entry closes when the lot is full.", TAHOE_BOOKINGS, TAHOE_AREAS)).toBe(false);
  });

  it("is applied when sorting a trip's notes", () => {
    const reserve = "Day 4: Reserve Christy Hill for a Friday table.";
    const o = organizeAssumptions({
      summary: { destination: "Lake Tahoe", duration: "", recommendedDates: "", totalBudget: "", highlights: [], assumptions: [reserve, "Smoke can close trails on any day."] },
      days: DAYS,
      bookingChecklist: [{ item: "Christy Hill dinner reservation (Day 4)" }],
    });
    expect(o.byStop.size).toBe(0);
    expect(o.summary.flatMap(g => g.items)).toEqual(["Smoke can close trails on any day."]);
  });
});
