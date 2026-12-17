import { describe, it, expect } from "vitest";
import {
  applicableMeta, closedAtHour, daySections, descriptionFacts, hoursStatus, isHoursText, organizeDayNotes, stopRole,
} from "./dayView";
import { organizeAssumptions } from "./assumptions";
import { makeMontreal } from "@/test/fixtures/montreal";
import { makeItinerary } from "@/test/fixtures/itinerary";

describe("stopRole", () => {
  it.each([
    [{ name: "Hotel checkout", tags: ["transit"] }, "logistics"],
    [{ name: "Arrive and check in", tags: ["transit"] }, "logistics"],
    [{ name: "Arrive at PDL Airport", tags: ["transit"] }, "logistics"],
    [{ name: "Bag drop at the hotel" }, "logistics"],
    [{ name: "Flight home from YUL", tags: ["transit"] }, "departure"],
    [{ name: "STM 747 Bus to YUL", mapQuery: "Montréal-Trudeau International Airport", tags: ["transit"] }, "departure"],
    [{ name: "Jean-Talon Market", tags: ["food"] }, "place"],
    [{ name: "Ferry to Vashon", tags: ["transit"], mapQuery: "Vashon Island" }, "place"],
  ])("%o is a %s", (a, role) => {
    expect(stopRole(a)).toBe(role);
  });
});

describe("applicableMeta", () => {
  it("keeps Free on a place, and drops it on a checkout or a flight", () => {
    expect(applicableMeta("place", "1 hour", "Free")).toEqual({ duration: "1 hour", cost: "Free" });
    expect(applicableMeta("logistics", "2 hours", "Free")).toEqual({ duration: undefined, cost: undefined });
    expect(applicableMeta("departure", "Varies", "Free")).toEqual({ duration: undefined, cost: undefined });
    expect(applicableMeta("place", "Flexible", "Free")).toEqual({ duration: undefined, cost: "Free" });
    expect(applicableMeta("departure", "45–70 min", "C$11.25")).toEqual({ duration: "45–70 min", cost: "C$11.25" });
    expect(applicableMeta("logistics", undefined, "Included in your rate")).toEqual({ duration: undefined, cost: undefined });
  });
});

describe("descriptionFacts", () => {
  it("takes a rating sentence out and keeps the number", () => {
    const f = descriptionFacts("Wander the stalls for maple butter. Rated 4.7★ (32,000 reviews) on Google.");
    expect(f.text).toBe("Wander the stalls for maple butter.");
    expect(f.rating).toEqual({ value: "4.7", count: "32,000" });
  });

  it("takes a rating parenthetical out of the first sentence", () => {
    const f = descriptionFacts("Fairmount Bagel (4.6★, 7,000 reviews) has rolled bagels by hand since 1919.");
    expect(f.text).toBe("Fairmount Bagel has rolled bagels by hand since 1919.");
    expect(f.rating?.value).toBe("4.6");
  });

  it("takes a price sentence out and offers its amount", () => {
    const f = descriptionFacts("Grab a warm sesame bagel straight from the oven. Expect about C$2 a bagel.");
    expect(f.text).toBe("Grab a warm sesame bagel straight from the oven.");
    expect(f.price).toBe("C$2 a bagel");
  });

  it("takes opening hours out, trimming the first sentence rather than dropping it", () => {
    const f = descriptionFacts("Browse the stalls of the covered market, open daily 7 a.m.–6 p.m.");
    expect(f.text).toBe("Browse the stalls of the covered market.");
    expect(f.hours).toBe("open daily 7 a.m.–6 p.m.");
    expect(f.hoursRange).toBe("7 a.m.–6 p.m.");

    const g = descriptionFacts("Grab a warm bagel. Open 24 hours, including New Year's Day.");
    expect(g.text).toBe("Grab a warm bagel.");
    expect(g.hours).toBe("Open 24 hours, including New Year's Day.");
  });

  it("takes out talk about how the plan was made", () => {
    expect(descriptionFacts("Grab a warm sesame bagel straight from the wood-fired oven, the bagel crawl trimmed to a single stop.").text)
      .toBe("Grab a warm sesame bagel straight from the wood-fired oven.");
    expect(descriptionFacts("Smoked meat on rye at the counter. It's the single deli stop of this trip.").text)
      .toBe("Smoked meat on rye at the counter.");
  });

  it("leaves prose without facts alone", () => {
    const text = "A loop past Balanced Rock and the Windows. Pullouts are a short walk from the car.";
    expect(descriptionFacts(text).text).toBe(text);
  });

  it("does not read road closures or 'close to' as opening hours", () => {
    expect(isHoursText("The pass road closes at 6 p.m. in snow.")).toBe(false);
    expect(isHoursText("A café close to the market, good at 9am.")).toBe(false);
    expect(isHoursText("Most cafés close early on New Year's Day.")).toBe(true);
  });
});

describe("hoursStatus", () => {
  it.each([
    ["Open 24 hours, including New Year's Day.", "open"],
    ["Patati Patata is closed on New Year's Day.", "closed"],
    ["Jean-Talon Market may have reduced holiday hours on January 1.", "changed"],
    ["Many stalls close early or stay shut.", "changed"],
    ["Might be closed on the holiday.", "changed"],
  ])("%s → %s", (text, status) => {
    expect(hoursStatus(text)).toBe(status);
  });
});

describe("organizeDayNotes on a holiday departure day", () => {
  const data = makeMontreal();
  const d = 3;
  const view = organizeDayNotes(data.days[d], d, organizeAssumptions(data));

  it("shows hours only as chips: no banner, and nowhere else on the day", () => {
    expect(view.banners).toEqual([]);
    expect([...view.periodNotes.values()].flat().some(isHoursText)).toBe(false);
    expect([...view.stopNotes.values()].flat().some(isHoursText)).toBe(false);
  });

  it("puts a status chip on each stop the hours are about", () => {
    expect(view.chips.get("d3-p0-dine0")).toMatchObject({ status: "open", label: "Open Jan 1" });
    expect(view.chips.get("d3-p0-a1")).toMatchObject({ status: "changed", label: "Hours may change" });
    expect(view.chips.has("d3-p0-a0")).toBe(false);
  });

  it("does not suggest a place that is closed that day", () => {
    expect([...view.closed]).toEqual(["d3-p1-dine0"]);
  });

  it("does not suggest a lunch that opens for dinner", () => {
    const late = makeMontreal();
    late.summary.assumptions = ["Day 4: Schwartz's Deli opens at 5 p.m. on New Year's Day."];
    const v = organizeDayNotes(late.days[d], d, organizeAssumptions(late));
    expect(v.closed.has("d3-p1-dine1")).toBe(true);
  });

  it("uses the trip's own date when it has one", () => {
    const dated = organizeDayNotes(data.days[d], d, organizeAssumptions(data), { dateLabel: "Jan 1" });
    expect(dated.chips.get("d3-p0-dine0")?.label).toBe("Open Jan 1");
  });

  it("leaves a day without hours notes as it was", () => {
    const moab = makeItinerary();
    moab.summary.assumptions = ["Day 1: Arches scenic drive pullouts fill by 10 a.m. in spring, so start early."];
    const v = organizeDayNotes(moab.days[0], 0, organizeAssumptions(moab));
    expect(v.banners).toEqual([]);
    expect(v.chips.size).toBe(0);
    expect(v.closed.size).toBe(0);
    expect(v.stopNotes.get("d0-p1-a0")).toHaveLength(1);
  });
});

describe("closedAtHour", () => {
  it.each([
    ["Opens at 5 p.m.", "Afternoon", "dining", true],
    ["Open 11:30 a.m.–3 p.m.", "Afternoon", "dining", false],
    ["Open 5 p.m.–11 p.m.", "Evening", "dining", false],
    ["Dinner only.", "Afternoon", "dining", true],
    ["Dinner only.", "Evening", "dining", false],
    ["Closed for lunch on Mondays.", "Afternoon", "dining", true],
    ["Open 7 a.m.–2 p.m.", "Evening", "dining", true],
    ["Opens at 1 p.m.", "Afternoon", "activity", false],
    ["Opens at 6 p.m.", "Afternoon", "activity", true],
    ["Open 24 hours, including New Year's Day.", "Morning", "dining", false],
  ] as const)("%s in the %s (%s) → %s", (text, period, kind, closed) => {
    expect(closedAtHour(text, period, kind)).toBe(closed);
  });
});

describe("daySections", () => {
  it("folds an evening holding only the flight into the afternoon", () => {
    const sections = daySections(makeMontreal().days[3]);
    expect(sections.map(s => s.label)).toEqual(["Morning", "Afternoon"]);
    expect(sections[1].items).toEqual([
      { kind: "dining", periodIdx: 1 },
      { kind: "activity", periodIdx: 1, itemIdx: 0 },
      { kind: "activity", periodIdx: 2, itemIdx: 0 },
    ]);
    expect(sections[1].notePeriods).toEqual([1, 2]);
  });

  it("skips a part of the day with nothing in it", () => {
    const day = makeItinerary().days[0];
    day.periods[1] = { label: "Afternoon", activities: [], dining: [] };
    expect(daySections(day).map(s => s.label)).toEqual(["Morning", "Evening"]);
  });

  it("keeps all three parts of an ordinary day", () => {
    expect(daySections(makeItinerary().days[0]).map(s => s.label)).toEqual(["Morning", "Afternoon", "Evening"]);
  });

  it("leaves out a closed stop, and a part of the day that is then empty", () => {
    const day = makeItinerary().days[0];
    const skip = new Set(["d0-p1-a0", "d0-p1-dine0"]);
    expect(daySections(day, 0, skip).map(s => s.label)).toEqual(["Morning", "Evening"]);
    const lunchOnly = new Set(["d0-p1-dine0"]);
    expect(daySections(day, 0, lunchOnly)[1].items).toEqual([{ kind: "activity", periodIdx: 1, itemIdx: 0 }]);
  });

  it("opens the next part with a morning flight", () => {
    const day = makeMontreal().days[3];
    day.periods = [day.periods[2], day.periods[0]].map((p, i) => ({ ...p, label: i ? "Afternoon" : "Morning" }));
    const sections = daySections(day);
    expect(sections.map(s => s.label)).toEqual(["Afternoon"]);
    expect(sections[0].items[0]).toEqual({ kind: "activity", periodIdx: 0, itemIdx: 0 });
  });
});
