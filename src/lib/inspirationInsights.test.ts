import { describe, expect, it } from "vitest";
import {
  changedFields, countInferred, fillFromReading, isInferred, mergeReadings, mergeVibes, readingTargets,
  syncNotePlaces, VIBE_FIELDS, type InferredLogistics, type InferredVibe, type TripReading,
} from "./inspirationInsights";
import { flightCost, stayPerNight } from "./budgetScale";
import type { TripPreferences } from "@/components/TripInputForm";

const defaults: TripPreferences = {
  media: [], cities: [],
  budgetAccommodation: 50, budgetFlight: 50,
  dateFlexibility: 'anytime', startDate: undefined, endDate: undefined, targetMonth: '',
  durationFlexibility: '1-week', durationDays: 7,
  noFlight: false, departureCity: '', flightDirectness: 'short-layover',
  travelers: '', atmosphere: [], adventureLevel: 'active', guidedPreference: 'some-guided',
  foodDrink: [], interests: [], additionalNotes: '',
};

const noLogistics: InferredLogistics = {
  when: null, duration: null, stayTier: null, flightTier: null, noFlight: null,
  departureAirport: null, flightDirectness: null, travelers: null, guidedPreference: null,
};

const coastal: InferredVibe = {
  summary: "coastal hikes, seafood, small towns",
  atmosphere: ["nature", "off-beaten-path"],
  adventureLevel: "none",
  foodDrink: ["local"],
  interests: ["nature"],
};

const notes = (logistics: Partial<InferredLogistics>, vibe: InferredVibe | null = null): TripReading => ({
  vibe, logistics: { ...noLogistics, ...logistics },
});

const fresh = { touched: new Set<string>(), auto: {} };

describe("readingTargets", () => {
  it("turns a reading into form values", () => {
    expect(readingTargets(notes({
      when: { month: "February" }, duration: "long-weekend", stayTier: "luxury", flightTier: "budget",
      noFlight: true, departureAirport: "JFK", travelers: "couple", guidedPreference: "self-guided",
    }, coastal))).toEqual({
      dateFlexibility: 'month', targetMonth: 'February', durationFlexibility: 'long-weekend',
      budgetAccommodation: 88, budgetFlight: 22, noFlight: true, departureCity: 'JFK',
      travelers: 'couple', guidedPreference: 'self-guided',
      atmosphere: ["nature", "off-beaten-path"], adventureLevel: "none", foodDrink: ["local"], interests: ["nature"],
    });
  });

  it("puts a stated price on the slider, ahead of the tier", () => {
    const t = readingTargets(notes({ stayTier: "luxury", stayPerNight: 80, flightFare: 500 }));
    expect(stayPerNight(t.budgetAccommodation!)).toBeGreaterThanOrEqual(75);
    expect(stayPerNight(t.budgetAccommodation!)).toBeLessThanOrEqual(85);
    expect(flightCost(t.budgetFlight!)).toBe(500);
  });

  it("puts a tier named in words in the middle of its band", () => {
    const t = readingTargets(notes({ stayTier: "moderate" }));
    expect(stayPerNight(t.budgetAccommodation!)).toBeGreaterThan(50);
    expect(stayPerNight(t.budgetAccommodation!)).toBeLessThan(100);
  });

  it("puts a budget tier named in words at prices that exist", () => {
    const t = readingTargets(notes({ stayTier: "budget", flightTier: "budget" }));
    expect(stayPerNight(t.budgetAccommodation!)).toBeGreaterThanOrEqual(40);
    expect(stayPerNight(t.budgetAccommodation!)).toBeLessThan(50);
    expect(flightCost(t.budgetFlight!)).toBeGreaterThanOrEqual(250);
    expect(flightCost(t.budgetFlight!)).toBeLessThan(300);
  });

  it("carries a group's head count", () => {
    expect(readingTargets(notes({ travelers: "friends", groupSize: 6 }))).toEqual({ travelers: 'friends', groupSize: 6 });
  });

  it("exact dates set the trip length too", () => {
    const t = readingTargets(notes({ when: { start: "2026-12-20", end: "2026-12-27" }, duration: "2-weeks" }));
    expect(t.dateFlexibility).toBe('strict');
    expect(t.startDate).toEqual(new Date(2026, 11, 20));
    expect(t.endDate).toEqual(new Date(2026, 11, 27));
    expect(t.durationFlexibility).toBe('strict');
    expect(t.durationDays).toBe(8);
  });

  it("a week or two of days uses the preset, other lengths are exact", () => {
    expect(readingTargets(notes({ duration: 7 })).durationFlexibility).toBe('1-week');
    expect(readingTargets(notes({ duration: 10 }))).toEqual({ durationFlexibility: 'strict', durationDays: 10 });
  });

  it("falls back to the best time to go only when the reading names no time", () => {
    const best = { label: "May – June" };
    expect(readingTargets(null, best)).toEqual({ dateFlexibility: 'month', targetMonth: 'May – June' });
    expect(readingTargets(notes({ when: { month: "October" } }), best).targetMonth).toBe('October');
    expect(readingTargets(notes({ when: { start: "2026-12-20", end: "2026-12-27" } }), best).targetMonth).toBeUndefined();
  });
});

describe("fillFromReading", () => {
  it("fills an untouched form", () => {
    const { updates } = fillFromReading(defaults, { targetMonth: 'February', dateFlexibility: 'month', atmosphere: ['city'] }, defaults, fresh);
    expect(updates).toEqual({ targetMonth: 'February', dateFlexibility: 'month', atmosphere: ['city'] });
  });

  it("leaves alone anything the traveler chose", () => {
    const prefs = { ...defaults, durationFlexibility: '2-weeks' as const, atmosphere: ['nature'] };
    const { updates } = fillFromReading(prefs, { durationFlexibility: 'weekend', atmosphere: ['city'], travelers: 'solo' }, defaults, fresh);
    expect(updates).toEqual({ travelers: 'solo' });
  });

  it("never fills a field the traveler touched, even one back at its default", () => {
    const { updates } = fillFromReading(defaults, { dateFlexibility: 'month', targetMonth: 'May' }, defaults,
      { touched: new Set(['dateFlexibility']), auto: {} });
    expect(updates).toEqual({ targetMonth: 'May' });
  });

  it("follows the reading as the notes change, and lets go of what they drop", () => {
    const first = fillFromReading(defaults, { dateFlexibility: 'month', targetMonth: 'March', travelers: 'couple' }, defaults, fresh);
    const filled = { ...defaults, ...first.updates };
    const second = fillFromReading(filled, { dateFlexibility: 'month', targetMonth: 'April' }, defaults, { touched: new Set(), auto: first.auto });
    expect(second.updates).toEqual({ targetMonth: 'April', travelers: '' });
    expect(second.auto).toEqual({ dateFlexibility: 'month', targetMonth: 'April' });
  });

  it("stops following a field once the traveler changes it", () => {
    const first = fillFromReading(defaults, { travelers: 'couple' }, defaults, fresh);
    const changed = { ...defaults, travelers: 'friends' as const };
    const second = fillFromReading(changed, { travelers: 'solo' }, defaults, { touched: new Set(), auto: first.auto });
    expect(second.updates).toEqual({});
    expect(second.auto).toEqual({});
  });

  it("may replace a remembered airport, but never empties it", () => {
    const remembered = { ...defaults, departureCity: 'BOS' };
    const state = { touched: new Set<string>(), auto: {}, presets: { departureCity: 'BOS' } };
    expect(fillFromReading(remembered, { departureCity: 'JFK' }, defaults, state).updates).toEqual({ departureCity: 'JFK' });
    const fromNotes = { ...defaults, departureCity: 'JFK' };
    expect(fillFromReading(fromNotes, {}, defaults, { ...state, auto: { departureCity: 'JFK' } }).updates).toEqual({});
  });
});

describe("changedFields", () => {
  it("compares dates by day and lists by membership", () => {
    const a = { ...defaults, startDate: new Date(2026, 0, 1), atmosphere: ['city', 'nature'] };
    const b = { ...defaults, startDate: new Date(2026, 0, 1), atmosphere: ['nature', 'city'], travelers: 'solo' as const };
    expect(changedFields(a, b)).toEqual(['travelers']);
  });
});

describe("isInferred and countInferred", () => {
  const prefs = { ...defaults, atmosphere: ["nature", "city"], adventureLevel: "none", interests: ["nature"], travelers: 'couple' as const };
  const inferred = { atmosphere: coastal.atmosphere, adventureLevel: "none", interests: ["nature"], travelers: 'couple' as const };

  it("marks only choices that still match", () => {
    expect(isInferred(prefs, inferred, 'atmosphere', 'nature')).toBe(true);
    expect(isInferred(prefs, inferred, 'atmosphere', 'city')).toBe(false);
    expect(isInferred(prefs, inferred, 'atmosphere', 'off-beaten-path')).toBe(false);
    expect(isInferred(prefs, inferred, 'travelers')).toBe(true);
    expect(isInferred(prefs, null, 'travelers')).toBe(false);
  });

  it("counts each matching choice", () => {
    // Who is going is a Logistics question now, so the couple isn't counted
    expect(countInferred(prefs, inferred, VIBE_FIELDS)).toBe(3);
    expect(countInferred(prefs, inferred, [...VIBE_FIELDS, 'travelers'])).toBe(4);
    expect(countInferred(prefs, null, VIBE_FIELDS)).toBe(0);
  });
});

describe("mergeReadings", () => {
  it("adds a second video's vibe to the first", () => {
    const city: InferredVibe = { summary: "night markets", atmosphere: ["city"], adventureLevel: null, foodDrink: ["local", "party"], interests: [] };
    expect(mergeVibes(coastal, city)).toEqual({
      summary: "night markets",
      atmosphere: ["nature", "off-beaten-path", "city"],
      adventureLevel: "none",
      foodDrink: ["local", "party"],
      interests: ["nature"],
    });
  });

  it("lets what the traveler wrote outrank what a video shows", () => {
    const video = notes({ when: { month: "Late March – April" }, duration: 3 });
    const written = notes({ when: { month: "October" }, travelers: "solo" });
    expect(mergeReadings(video, written)?.logistics).toEqual({
      ...noLogistics, when: { month: "October" }, duration: 3, travelers: "solo",
    });
  });

  it("keeps what it has when a reading is empty", () => {
    const only = notes({ travelers: "solo" });
    expect(mergeReadings(only, null, { vibe: null, logistics: null })).toBe(only);
    expect(mergeReadings(null, undefined)).toBeNull();
  });
});

describe("syncNotePlaces", () => {
  const never = () => false;

  it("adds places the notes name, skipping ones already listed", () => {
    const { cities, fromNotes } = syncNotePlaces(["Lisbon, Portugal"], ["Lisbon", "Porto"], new Set(), never);
    expect(cities).toEqual(["Lisbon, Portugal", "Porto"]);
    expect([...fromNotes]).toEqual(["porto"]);
  });

  it("takes back a place the notes no longer mention, but not one from elsewhere", () => {
    const { cities } = syncNotePlaces(["Kyoto", "Porto"], ["Lisbon"], new Set(["porto"]), never);
    expect(cities).toEqual(["Kyoto", "Lisbon"]);
  });

  it("does not bring back a place the traveler removed", () => {
    expect(syncNotePlaces([], ["Porto"], new Set(), p => p === "Porto").cities).toEqual([]);
  });
});

describe("how hard an active trip should be", () => {
  const reading = (adventureLevel: string | null, activityLevel: string | null) =>
    readingTargets({ vibe: { ...coastal, adventureLevel, activityLevel }, logistics: null });

  it("fills the slider for an active trip", () => {
    expect(reading("active", "hard").activityLevel).toBe("hard");
    expect(reading(null, "easy").activityLevel).toBe("easy");
  });

  it("is left alone when the trip isn't an active one, or nothing was said", () => {
    expect(reading("none", "hard")).not.toHaveProperty("activityLevel");
    expect(reading("active", null)).not.toHaveProperty("activityLevel");
  });
});
