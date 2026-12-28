import { describe, it, expect } from "vitest";
import { withAddedDays } from "./addedDays";
import { buildEditableItinerary, mergeEditedItinerary } from "./itineraryEdit";
import { dayDates } from "./stayLinks";
import { makeItinerary } from "@/test/fixtures/itinerary";
import type { ItineraryData } from "@/types/itinerary";

const withDays = (n: number): ItineraryData => {
  const data = makeItinerary();
  return { ...data, days: Array.from({ length: n }, (_, i) => ({ ...data.days[0], dayNumber: i + 1 })) };
};
const edit = (previous: ItineraryData, days: number) =>
  mergeEditedItinerary(JSON.stringify(withDays(days)), previous)!;

describe("days added by an edit", () => {
  it("counts them across edits, and never sends the count to the model", () => {
    const once = edit(withDays(3), 4);
    expect(once.addedDays).toBe(1);
    expect(edit(once, 5).addedDays).toBe(2);
    expect(edit(once, 3)).not.toHaveProperty("addedDays");
    expect(buildEditableItinerary({ content: "", structuredData: once })).not.toContain("addedDays");
  });

  it("dates the last day of a trip made longer", () => {
    const start = new Date(2027, 3, 10);
    const { endDate, durationDays } = withAddedDays({ endDate: new Date(2027, 3, 12), durationDays: 3 }, { addedDays: 1 });
    expect(durationDays).toBe(4);
    expect(dayDates(withDays(4).days, start, endDate)[3]?.getDate()).toBe(13);
  });

  it("leaves the dates alone when the trip is as long as planned, or shorter", () => {
    const prefs = { endDate: "2027-04-12T12:00:00.000Z", durationDays: 3 };
    expect(withAddedDays(prefs, {})).toBe(prefs);
    expect(withAddedDays(prefs, { addedDays: -1 })).toBe(prefs);
  });
});
