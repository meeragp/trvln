import { describe, expect, it } from "vitest";
import { adultsFor, buildStayLinks, isVacationRental, stayDates } from "./stayLinks";

describe("isVacationRental", () => {
  it("recognises rental types and leaves hotels alone", () => {
    expect(isVacationRental({ name: "Whole apartment in Alfama", type: "Vacation rental" })).toBe(true);
    expect(isVacationRental({ name: "Casa do Mar", type: "Villa" })).toBe(true);
    expect(isVacationRental({ name: "Desert Lodge", type: "Hotel" })).toBe(false);
    expect(isVacationRental({ name: "Pensão Amor", type: "Guesthouse" })).toBe(false);
    expect(isVacationRental({ name: "Desert Lodge" })).toBe(false);
    expect(isVacationRental({ name: "Casa Ana", type: "Homestay" })).toBe(false);
  });
});

describe("buildStayLinks", () => {
  const search = { checkin: "2027-05-01", checkout: "2027-05-05", adults: 2 };

  it("searches a hotel by name on the hotel sites and its area on the rental sites", () => {
    const links = buildStayLinks(
      { name: "Desert Lodge", type: "Hotel", area: "Downtown, Moab" }, "Moab", search,
    );
    expect(links.map(l => l.provider)).toEqual(["Booking.com", "Expedia", "Airbnb", "VRBO"]);
    expect(links[0].url).toBe(
      "https://www.booking.com/searchresults.html?ss=Desert%20Lodge%2C%20Moab&checkin=2027-05-01&checkout=2027-05-05&group_adults=2",
    );
    expect(links[1].url).toBe(
      "https://www.expedia.com/Hotel-Search?destination=Desert%20Lodge%2C%20Moab&startDate=2027-05-01&endDate=2027-05-05&adults=2",
    );
    expect(links[2].url).toBe(
      "https://www.airbnb.com/s/Downtown%2C%20Moab/homes?checkin=2027-05-01&checkout=2027-05-05&adults=2",
    );
    expect(links[3].url).toBe(
      "https://www.vrbo.com/search?destination=Downtown%2C%20Moab&startDate=2027-05-01&endDate=2027-05-05&adults=2",
    );
  });

  it("puts the rental sites first for a rental and searches its area everywhere", () => {
    const links = buildStayLinks(
      { name: "Whole apartment in Alfama", type: "Vacation rental", area: "Alfama, Lisbon" }, "Lisbon",
    );
    expect(links.map(l => l.provider)).toEqual(["Airbnb", "VRBO", "Booking.com", "Expedia"]);
    expect(links[0].url).toBe("https://www.airbnb.com/s/Alfama%2C%20Lisbon/homes");
    expect(links[2].url).toBe("https://www.booking.com/searchresults.html?ss=Alfama%2C%20Lisbon");
  });

  it("falls back to the stop's location when an option has no area", () => {
    const [, , airbnb] = buildStayLinks({ name: "Desert Lodge", type: "Hotel" }, "Moab");
    expect(airbnb.url).toBe("https://www.airbnb.com/s/Moab/homes");
  });
});

describe("stayDates", () => {
  it("gives each stop its own dates from the trip start", () => {
    expect(stayDates([{ nights: 3 }, { nights: 2 }], "2027-05-01T12:00:00", "2027-05-06T12:00:00")).toEqual([
      { checkin: "2027-05-01", checkout: "2027-05-04" },
      { checkin: "2027-05-04", checkout: "2027-05-06" },
    ]);
  });

  it("drops dates once the nights run past the trip's end", () => {
    expect(stayDates([{ nights: 3 }, { nights: 9 }], "2027-05-01T12:00:00", "2027-05-06T12:00:00")).toEqual([
      { checkin: "2027-05-01", checkout: "2027-05-04" },
      undefined,
    ]);
  });

  it("gives no dates without a start date", () => {
    expect(stayDates([{ nights: 3 }], undefined)).toEqual([undefined]);
  });
});

describe("adultsFor", () => {
  it("prefills only the guest counts it can know", () => {
    expect(adultsFor("solo")).toBe(1);
    expect(adultsFor("couple")).toBe(2);
    expect(adultsFor("family")).toBeUndefined();
    expect(adultsFor("friends")).toBeUndefined();
  });

  it("counts a group of friends once the head count is known, never a family", () => {
    expect(adultsFor("friends", 6)).toBe(6);
    expect(adultsFor("family", 4)).toBeUndefined();
    expect(adultsFor("couple", 6)).toBe(2);
  });
});
