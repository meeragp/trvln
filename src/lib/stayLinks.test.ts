import { describe, expect, it } from "vitest";
import { adultsFor, buildStayLinks, hotelPages, isVacationRental, monthStart, perRoomFor, stayCardUrl, stayDates } from "./stayLinks";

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

  it("searches a hotel for one ordinary room but a rental for the whole group", () => {
    const group = { checkin: "2027-05-01", checkout: "2027-05-05", adults: 6, perRoom: 2 };
    const hotel = buildStayLinks({ name: "Desert Lodge", type: "Hotel", area: "Downtown, Moab" }, "Moab", group);
    expect(hotel[0].url).toBe(
      "https://www.booking.com/searchresults.html?ss=Desert%20Lodge%2C%20Moab&checkin=2027-05-01&checkout=2027-05-05&group_adults=2",
    );
    expect(hotel[1].url).toBe(
      "https://www.expedia.com/Hotel-Search?destination=Desert%20Lodge%2C%20Moab&startDate=2027-05-01&endDate=2027-05-05&adults=2",
    );
    expect(hotel[2].url).toBe(
      "https://www.airbnb.com/s/Downtown%2C%20Moab/homes?checkin=2027-05-01&checkout=2027-05-05&adults=6",
    );

    const rental = buildStayLinks({ name: "Whole house", type: "Vacation rental", area: "Downtown, Moab" }, "Moab", group);
    expect(rental[2].url).toBe(
      "https://www.booking.com/searchresults.html?ss=Downtown%2C%20Moab&checkin=2027-05-01&checkout=2027-05-05&group_adults=6",
    );
    expect(rental[3].url).toBe(
      "https://www.expedia.com/Hotel-Search?destination=Downtown%2C%20Moab&startDate=2027-05-01&endDate=2027-05-05&adults=6",
    );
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
    expect(adultsFor("family", 5)).toBeUndefined();
    expect(adultsFor("friends", 6)).toBe(6);
    // A trip saved before the head count existed plans for the default of 4
    expect(adultsFor("friends")).toBe(4);
  });
});

describe("perRoomFor", () => {
  it("puts a friends group in ordinary rooms for two", () => {
    expect(perRoomFor("friends", 6)).toBe(2);
    expect(perRoomFor("friends", 5)).toBe(2);
    expect(perRoomFor("friends", 2)).toBeUndefined();
    expect(perRoomFor("couple")).toBeUndefined();
    expect(perRoomFor("family", 6)).toBeUndefined();
  });
});

describe("monthStart", () => {
  const today = new Date(2026, 11, 7); // Dec 7, 2026
  const iso = (d: Date | undefined) => d && `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

  it("puts a month trip in the next such month", () => {
    expect(iso(monthStart("February (dry season high season)", today))).toBe("2027-2-1");
    expect(iso(monthStart("Feb", today))).toBe("2027-2-1");
    expect(iso(monthStart("Late March to early April", today))).toBe("2027-3-20");
    expect(iso(monthStart("mid-June", today))).toBe("2027-6-10");
  });

  it("uses a named day or year", () => {
    expect(iso(monthStart("February 14–21", today))).toBe("2027-2-14");
    expect(iso(monthStart("Feb 2028", today))).toBe("2028-2-1");
    expect(monthStart("February 2025", today)).toBeUndefined();
  });

  it("takes the rest of the current month from tomorrow", () => {
    expect(iso(monthStart("December", today))).toBe("2026-12-8");
  });

  it("finds no month in text without one", () => {
    expect(monthStart("Anytime — you may want shoulder season", today)).toBeUndefined();
    expect(monthStart(undefined, today)).toBeUndefined();
  });

  it("chains each stop's dates from the example start", () => {
    expect(stayDates([{ nights: 3 }, { nights: 4 }], monthStart("February", today))).toEqual([
      { checkin: "2027-02-01", checkout: "2027-02-04" },
      { checkin: "2027-02-04", checkout: "2027-02-08" },
    ]);
  });
});

describe("hotel property pages", () => {
  const pages = {
    for: "Hotel El Bosque",
    booking: "https://www.booking.com/hotel/cr/el-bosque.html",
    expedia: "https://www.expedia.com/Monteverde-Hotels-Hotel-El-Bosque.h1234567.Hotel-Information",
    website: "https://www.hotelelbosque.com/",
  };
  const opt = { name: "Hotel El Bosque", type: "Hotel", area: "Santa Elena, Monteverde", pages };
  const search = { checkin: "2027-02-04", checkout: "2027-02-08", adults: 2 };

  it("links the hotel's own pages, dated, plus its website", () => {
    const links = buildStayLinks(opt, "Monteverde", search);
    expect(links.map(l => l.provider)).toEqual(["Booking.com", "Expedia", "Hotel site", "Airbnb", "VRBO"]);
    expect(links[0].url).toBe(
      "https://www.booking.com/hotel/cr/el-bosque.html?checkin=2027-02-04&checkout=2027-02-08&group_adults=2&no_rooms=1&group_children=0",
    );
    expect(links[1].url).toBe(
      "https://www.expedia.com/Monteverde-Hotels-Hotel-El-Bosque.h1234567.Hotel-Information?chkin=2027-02-04&chkout=2027-02-08&rm1=a2",
    );
    expect(links[2].url).toBe("https://www.hotelelbosque.com/");
  });

  it("ignores pages found for another name, or of the wrong shape", () => {
    expect(hotelPages({ name: "Hotel Belmar", pages })).toEqual({});
    expect(hotelPages({ name: "Hotel El Bosque", pages: { ...pages, booking: "https://www.booking.com/searchresults.html?ss=x", expedia: "https://evil.example/h1.Hotel-Information", website: "javascript:alert(1)" } }))
      .toEqual({ booking: undefined, expedia: undefined, website: undefined, looked: true });
    const [booking] = buildStayLinks({ ...opt, name: "Hotel Belmar" }, "Monteverde", search);
    expect(booking.url).toContain("searchresults.html?ss=Hotel%20Belmar");
  });
});

describe("after the lookup", () => {
  const search = { checkin: "2027-06-01", checkout: "2027-06-04", adults: 2 };

  it("searches the area, not the name, on a site where the hotel was not found", () => {
    const opt = { name: "Tahoe City Inn", type: "Hotel", area: "Tahoe City, Lake Tahoe", pages: { for: "Tahoe City Inn" } };
    const [booking, expedia] = buildStayLinks(opt, "Tahoe City", search);
    expect(booking.url).toContain("ss=Tahoe%20City%2C%20Lake%20Tahoe&");
    expect(expedia.url).toContain("destination=Tahoe%20City%2C%20Lake%20Tahoe&");
    // Before the lookup has answered, the name is searched
    const [before] = buildStayLinks({ ...opt, pages: undefined }, "Tahoe City", search);
    expect(before.url).toContain("ss=Tahoe%20City%20Inn&");
  });

  it("opens the card on the hotel's Booking.com page, else its website, else the first link", () => {
    const base = { name: "Pepper Tree Inn", type: "Hotel", area: "Tahoe City" };
    const withPage = { ...base, pages: { for: "Pepper Tree Inn", booking: "https://www.booking.com/hotel/us/pepper-tree-inn.html", website: "https://peppertreetahoe.com/" } };
    expect(stayCardUrl(withPage, buildStayLinks(withPage, "Tahoe City", search)))
      .toBe("https://www.booking.com/hotel/us/pepper-tree-inn.html?checkin=2027-06-01&checkout=2027-06-04&group_adults=2&no_rooms=1&group_children=0");
    const siteOnly = { ...base, pages: { for: "Pepper Tree Inn", website: "https://peppertreetahoe.com/" } };
    expect(stayCardUrl(siteOnly, buildStayLinks(siteOnly, "Tahoe City", search))).toBe("https://peppertreetahoe.com/");
    const links = buildStayLinks(base, "Tahoe City", search);
    expect(stayCardUrl(base, links)).toBe(links[0].url);
  });
});
