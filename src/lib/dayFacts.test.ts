import { describe, it, expect } from "vitest";
import { checkoutTime, daySpend, dayWalking, formatSpend, perPerson } from "./dayFacts";
import { buildDayStops } from "./dayRoute";
import { makeMontreal } from "@/test/fixtures/montreal";
import { makeItinerary } from "@/test/fixtures/itinerary";

describe("perPerson", () => {
  it.each([
    ["C$2–C$15/person", null, { currency: "C$", low: 2, high: 15 }],
    ["C$11.25", null, { currency: "C$", low: 11.25, high: 11.25 }],
    ["Free entry", null, { low: 0, high: 0 }],
    ["$30 per vehicle", 2, { currency: "$", low: 15, high: 15 }],
    ["€80 for two", null, { currency: "€", low: 40, high: 40 }],
    ["CAD 20–30 per person", null, { currency: "C$", low: 20, high: 30 }],
  ] as const)("%s (party %s)", (price, party, expected) => {
    expect(perPerson(price, party)).toEqual(expected);
  });
  it("can't split a group price without knowing the party", () => {
    expect(perPerson("$30 per vehicle", null)).toBeNull();
  });
  it("reads nothing from a price with no amount", () => {
    expect(perPerson("Varies", null)).toBeNull();
  });
});

describe("daySpend", () => {
  it("adds up the day's stops and main meals, leaving out what is closed", () => {
    const data = makeMontreal();
    // Bagel 2–15, market free, bus 11.25, lunch (Patati closed → Schwartz's) 15–25, flight free.
    const spend = daySpend(data.days[3], 3, { skip: new Set(["d3-p1-dine0"]) })!;
    expect(spend).toMatchObject({ currency: "C$", low: 28, high: 52 });
    expect(formatSpend(spend)).toBe("C$28–52");
  });
  it("counts a group price only when the party is known", () => {
    const moab = makeItinerary().days[0];
    expect(daySpend(moab, 0, { headCount: 2 })!.uncounted).toBe(0);
    expect(daySpend(moab, 0)!.uncounted).toBe(1);
  });
});

describe("checkoutTime", () => {
  it("says when the day's checkout is", () => {
    const day = makeMontreal().days[3];
    expect(checkoutTime(day, 3)).toBe("Morning");
    day.periods[0].activities[0].description = "Check out by 11 a.m. and leave your bags at the desk.";
    expect(checkoutTime(day, 3)).toBe("By 11 a.m.");
  });
  it("is null on a day with no checkout", () => {
    expect(checkoutTime(makeItinerary().days[1], 1)).toBeNull();
  });
});

describe("dayWalking", () => {
  it("adds up only the legs that are walks", () => {
    const day = makeMontreal().days[3];
    // Every leg on Day 4 is a ride except the last few metres at the airport.
    expect(dayWalking(buildDayStops(day, 3), false)).toBeNull();
    // Breakfast next to the market: a real walk.
    day.periods[0].dining![0].coords = { lat: 45.5330, lng: -73.6120 };
    day.periods[0].activities[0].coords = { lat: 45.5345, lng: -73.6170 };
    const w = dayWalking(buildDayStops(day, 3), false)!;
    expect(w.distance).toMatch(/m$|km$/);
    expect(w.minutes).toBeGreaterThan(0);
  });
});
