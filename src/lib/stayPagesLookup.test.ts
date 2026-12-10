import { describe, expect, it } from "vitest";
import { applyStayPages, staysToLookUp } from "./stayPagesLookup";
import { makeItinerary } from "@/test/fixtures/itinerary";
import type { ItineraryData } from "@/types/itinerary";

const trip = (): ItineraryData => {
  const data = makeItinerary();
  data.accommodation = [{
    location: "Tahoe City",
    nights: 3,
    options: [
      { name: "Pepper Tree Inn", type: "Hotel", pricePerNight: "$150", url: "x", isPrimary: true },
      { name: "Tahoe City Inn", type: "Hotel", pricePerNight: "$170", url: "x", isPrimary: false },
      { name: "Whole cabin in Tahoe City", type: "Vacation rental", pricePerNight: "$300", url: "x", isPrimary: false },
      { name: "Hotels in Kings Beach", type: "Hotel", pricePerNight: "$200", url: "x", isPrimary: false },
    ],
  }];
  return data;
};

describe("staysToLookUp", () => {
  it("asks about each named hotel once, and not rentals or area picks", () => {
    expect(staysToLookUp(trip())).toEqual([
      { name: "Pepper Tree Inn", location: "Tahoe City", type: "Hotel" },
      { name: "Tahoe City Inn", location: "Tahoe City", type: "Hotel" },
    ]);
  });

  it("skips a hotel already looked up under its current name, and asks again after a rename", () => {
    const data = trip();
    data.accommodation[0].options[0].pages = { for: "Pepper Tree Inn" };
    data.accommodation[0].options[1].pages = { for: "Old Name" };
    expect(staysToLookUp(data).map(s => s.name)).toEqual(["Tahoe City Inn"]);
  });
});

describe("applyStayPages", () => {
  it("attaches each hotel's own answer, found or not", () => {
    const next = applyStayPages(trip(), [
      { name: "Pepper Tree Inn", location: "Tahoe City", pages: { for: "Pepper Tree Inn", booking: "https://www.booking.com/hotel/us/pepper-tree-inn.html" } },
      { name: "Tahoe City Inn", location: "Tahoe City", pages: { for: "Tahoe City Inn" } },
    ]);
    expect(next.accommodation[0].options[0].pages?.booking).toBe("https://www.booking.com/hotel/us/pepper-tree-inn.html");
    expect(next.accommodation[0].options[1].pages).toEqual({ for: "Tahoe City Inn" });
    expect(next.accommodation[0].options[2].pages).toBeUndefined();
  });

  it("leaves the trip alone when nothing applies", () => {
    const data = trip();
    expect(applyStayPages(data, [{ name: "Elsewhere", location: "Tahoe City", pages: { for: "Elsewhere" } }])).toBe(data);
  });
});
