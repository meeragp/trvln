import { describe, expect, it } from "vitest";
import { restaurantUrl, stopUrl } from "./stopLink";

const MAPS = "https://www.google.com/maps/search/?api=1&query=";
const coords = { lat: 19.4, lng: -99.2, placeId: "abc_123", placeName: "kurimanzutto" };

describe("stopUrl", () => {
  it("keeps the stop's own page", () => {
    expect(stopUrl("https://www.kurimanzutto.com/", "Gallery walk", "Mexico City", { coords })).toBe("https://www.kurimanzutto.com/");
  });
  it("opens the exact place rather than searching the title", () => {
    const exact = `${MAPS}kurimanzutto&query_place_id=abc_123`;
    expect(stopUrl(undefined, "Gallery walk", "Mexico City", { coords })).toBe(exact);
    expect(stopUrl(`${MAPS}galleries+Mexico+City`, "Gallery walk", "Mexico City", { coords })).toBe(exact);
  });
  it("searches the place's name, then the title, when the id is unknown", () => {
    expect(stopUrl("", "Gallery walk", "Mexico City", { mapQuery: "kurimanzutto, Mexico City" })).toBe(`${MAPS}kurimanzutto%2C%20Mexico%20City`);
    expect(stopUrl("N/A", "Gallery walk", "Mexico City")).toBe(`${MAPS}Gallery%20walk%20Mexico%20City`);
    expect(stopUrl(`${MAPS}Moab+Diner`, "Moab Diner", "Moab")).toBe(`${MAPS}Moab+Diner`);
  });
});

describe("restaurantUrl", () => {
  it("never opens Tripadvisor, in any country", () => {
    for (const host of ["www.tripadvisor.com", "tripadvisor.com.mx", "www.tripadvisor.co.uk"]) {
      expect(restaurantUrl(`https://${host}/Restaurant_Review-x`, "Contramar", "Mexico City")).toBe(`${MAPS}Contramar%20Mexico%20City`);
    }
    expect(restaurantUrl("www.tripadvisor.com/x", "Contramar", "Mexico City", { coords: { ...coords, placeName: "Contramar" } }))
      .toBe(`${MAPS}Contramar&query_place_id=abc_123`);
  });
  it("keeps OpenTable and the restaurant's own site", () => {
    for (const url of ["https://www.opentable.com/r/contramar", "https://contramar.com.mx/"]) {
      expect(restaurantUrl(url, "Contramar", "Mexico City", { coords })).toBe(url);
    }
  });
});
