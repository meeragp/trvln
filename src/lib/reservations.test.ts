import { describe, expect, it } from "vitest";
import type { AccommodationLocation, BookingItem } from "@/types/itinerary";
import { reservationsToShow } from "./reservations";

const item = (text: string, priority: BookingItem["priority"] = "medium"): BookingItem => ({
  item: text, leadTime: "1 week ahead", estimatedCost: "$20", url: "https://example.com", priority,
});

const stays: AccommodationLocation[] = [{
  location: "Sintra",
  nights: 2,
  options: [{ name: "Tivoli Palácio de Seteais", pricePerNight: "$400", url: "", isPrimary: true }],
}];

describe("reservationsToShow", () => {
  it("drops flights and stays that have their own sections", () => {
    const shown = reservationsToShow([
      item("Flights to Lisbon", "high"),
      item("Tivoli Palacio de Seteais, 2 nights", "high"),
      item("Hotel in Lisbon"),
      item("Pena Palace timed entry"),
    ], stays, true);
    expect(shown.map(b => b.item)).toEqual(["Pena Palace timed entry"]);
  });

  it("keeps flights when the trip shows none, and flying that is the activity", () => {
    const shown = reservationsToShow([
      item("Flights to Moab"),
      item("Scenic flight over Canyonlands"),
    ], [], false);
    expect(shown).toHaveLength(2);
    expect(reservationsToShow([item("Helicopter flight over the glacier")], [], true)).toHaveLength(1);
  });

  it("puts what to book first at the top", () => {
    const shown = reservationsToShow([
      item("Market tour", "low"),
      item("Arches timed entry", "high"),
      item("Dinner at Sal Grosso", "medium"),
    ], [], false);
    expect(shown.map(b => b.priority)).toEqual(["high", "medium", "low"]);
  });
});
