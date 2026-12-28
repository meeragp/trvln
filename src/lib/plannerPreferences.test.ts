import { describe, expect, it } from "vitest";
import { forOption, plannerPreferences } from "./plannerPreferences";

describe("plannerPreferences", () => {
  it("reads the wish and the Anything else box as one set of notes, wish first", () => {
    const out = plannerPreferences({ additionalNotes: "Lisbon in May", extraNotes: "something chill on Sunday" });
    expect(out.additionalNotes).toBe("Lisbon in May\n\nAlso: something chill on Sunday");
    expect("extraNotes" in out).toBe(false);
  });

  it("uses whichever box was filled in", () => {
    expect(plannerPreferences({ additionalNotes: "  Lisbon  ", extraNotes: "" }).additionalNotes).toBe("Lisbon");
    expect(plannerPreferences({ additionalNotes: "", extraNotes: "no seafood" }).additionalNotes).toBe("no seafood");
  });

  it("keeps the other airports, without blanks or repeats of the main one", () => {
    const out = plannerPreferences({
      additionalNotes: "", departureCity: "BOS", extraDepartures: ["", "ORD", "bos", "ORD", " DEN "], travelers: "friends",
    });
    expect(out.extraDepartures).toEqual(["ORD", "DEN"]);
  });

  it("drops other airports left over when the trip became a solo one", () => {
    const out = plannerPreferences({ additionalNotes: "", departureCity: "BOS", extraDepartures: ["ORD"], travelers: "solo" });
    expect(out.extraDepartures).toEqual([]);
  });
});

describe("forOption", () => {
  it("takes an option's own destination over the trip's, and the trip's when it has none", () => {
    const prefs = { cities: ["La Paz, Bolivia"], additionalNotes: "x" };
    expect(forOption(prefs, { destination: ["Cusco, Peru"] })).toEqual({ cities: ["Cusco, Peru"], additionalNotes: "x" });
    expect(forOption(prefs, {})).toBe(prefs);
    expect(forOption(prefs, undefined)).toBe(prefs);
  });
});
