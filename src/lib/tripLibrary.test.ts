import { describe, expect, it } from "vitest";
import { crewLine, defaultTab, lastOpened, namesList, normalizeTripRow, tripsFor, splitTitle, tabCounts, tripPhoto, type TripSummary } from "./tripLibrary";
import { coverKey } from "./tripPictures";

const trip = (over: Partial<TripSummary>): TripSummary => ({
  id: over.id ?? "t",
  title: "Oaxaca, Mexico · Dec 2026",
  place: "Oaxaca, Mexico",
  when: "Dec 2026",
  photo: null,
  createdAt: "2026-12-14T00:00:00Z",
  openedAt: null,
  saved: false,
  shareToken: null,
  themes: [],
  shareStatus: null,
  people: [],
  lastReplyAt: null,
  wish: "",
  ...over,
});

describe("normalizeTripRow", () => {
  it("reads a list_my_trips row and drops malformed parts", () => {
    expect(normalizeTripRow({
      id: "a",
      title: "Uyuni, Bolivia · May",
      created_at: "2026-12-14T00:00:00Z",
      saved: false,
      share_token: null,
      themes: [{ name: "Salt & Stars", emoji: "✨" }, { emoji: "x" }, "junk"],
      share_status: "live",
      people: [{ name: " Ana ", weighedIn: true }, { name: "" }, { name: "Ben" }],
      last_reply_at: null,
    })).toEqual({
      id: "a",
      title: "Uyuni, Bolivia · May",
      place: "Uyuni, Bolivia",
      when: "May",
      photo: null,
      createdAt: "2026-12-14T00:00:00Z",
      openedAt: null,
      saved: false,
      shareToken: null,
      themes: [{ name: "Salt & Stars", emoji: "✨" }],
      shareStatus: "live",
      people: [{ name: "Ana", weighedIn: true }, { name: "Ben", weighedIn: false }],
      lastReplyAt: null,
      wish: "",
    });
  });

  it("keeps the trip's wish with its pasted links taken out", () => {
    expect(normalizeTripRow({ id: "a", title: "x", wish: "https://www.tiktok.com/t/1 dark skies,  no crowds" })?.wish)
      .toBe("dark skies, no crowds");
    expect(normalizeTripRow({ id: "a", title: "x", wish: null })?.wish).toBe("");
  });

  it("treats a row without the saved column as saved (older rows were all explicit saves)", () => {
    expect(normalizeTripRow({ id: "a", title: "x" })?.saved).toBe(true);
    expect(normalizeTripRow({ id: "a", title: "x", share_status: "weird" })?.shareStatus).toBeNull();
    expect(normalizeTripRow(null)).toBeNull();
    expect(normalizeTripRow({ title: "no id" })).toBeNull();
  });
});

describe("tripsFor", () => {
  const saved = trip({ id: "saved", saved: true, createdAt: "2026-12-01T00:00:00Z" });
  const shared = trip({ id: "shared", shareStatus: "live", createdAt: "2026-12-02T00:00:00Z" });
  const both = trip({ id: "both", saved: true, shareStatus: "off", createdAt: "2026-12-03T00:00:00Z", openedAt: "2026-12-14T00:00:00Z" });
  const unkept = trip({ id: "unkept", createdAt: "2026-12-10T00:00:00Z" });
  const all = [unkept, both, shared, saved];

  it("filters Saved and Shared", () => {
    expect(tripsFor(all, "saved").map(t => t.id)).toEqual(["both", "saved"]);
    expect(tripsFor(all, "shared").map(t => t.id)).toEqual(["both", "shared"]);
  });

  it("lists every trip in History, most recently opened first", () => {
    expect(tripsFor(all, "history").map(t => t.id)).toEqual(["both", "unkept", "shared", "saved"]);
  });

  it("counts and picks a starting tab", () => {
    expect(tabCounts(all)).toEqual({ saved: 2, shared: 2, history: 4 });
    expect(defaultTab(all)).toBe("saved");
    expect(defaultTab([unkept, shared])).toBe("history");
  });
});

describe("namesList", () => {
  it("joins names the way a sentence would", () => {
    expect(namesList([])).toBe("");
    expect(namesList(["Ana"])).toBe("Ana");
    expect(namesList(["Ana", "Ben"])).toBe("Ana and Ben");
    expect(namesList(["Ana", "Ben", "Cy"])).toBe("Ana, Ben and Cy");
    expect(namesList(["Ana", "Ben", "Cy", "Di", "Ed"])).toBe("Ana, Ben and 3 others");
  });
});

describe("crewLine", () => {
  it("is null for a trip never shared", () => {
    expect(crewLine({ shareStatus: null, people: [] })).toBeNull();
  });

  it("waits for replies before anyone joins", () => {
    expect(crewLine({ shareStatus: "live", people: [] })).toMatchObject({ headline: "Shared", detail: "Waiting for replies", live: true });
    expect(crewLine({ shareStatus: "off", people: [] })).toMatchObject({ detail: "Link turned off", live: false });
  });

  it("names who it went to and how many weighed in", () => {
    const people = [{ name: "Ana", weighedIn: true }, { name: "Ben", weighedIn: false }];
    expect(crewLine({ shareStatus: "live", people })).toEqual({
      headline: "Shared with Ana and Ben", detail: "1 of 2 weighed in", complete: false, live: true,
    });
    expect(crewLine({ shareStatus: "live", people: people.map(p => ({ ...p, weighedIn: false })) })?.detail).toBe("No replies yet");
    expect(crewLine({ shareStatus: "live", people: people.map(p => ({ ...p, weighedIn: true })) })).toMatchObject({
      detail: "Everyone's weighed in", complete: true,
    });
    expect(crewLine({ shareStatus: "off", people })?.detail).toBe("1 of 2 weighed in · link turned off");
  });
});

describe("splitTitle", () => {
  it("takes the dates off the end", () => {
    expect(splitTitle("Oaxaca, Mexico · Dec 2026 – Jan 2027")).toEqual({ place: "Oaxaca, Mexico", when: "Dec 2026 – Jan 2027" });
    expect(splitTitle("Bolivia (La Paz · Uyuni) · May")).toEqual({ place: "Bolivia (La Paz · Uyuni)", when: "May" });
    expect(splitTitle("Lisbon")).toEqual({ place: "Lisbon", when: "" });
  });
});

describe("tripPhoto", () => {
  const photo = (name: string) => ({ name, placeId: "p", attributions: [{ displayName: "Ana" }] });

  it("uses an option's own cover only when it was found for that option", () => {
    const theme = { name: "Salt & Stars", tagline: "Flats at night" };
    expect(tripPhoto([{ ...theme, cover: { for: coverKey(theme), photo: photo("own") } }])?.name).toBe("own");
    expect(tripPhoto([{ ...theme, cover: { for: "[\"Other\",\"\"]", photo: photo("stale") }, photo: photo("moment") }])?.name).toBe("moment");
  });

  it("falls through to later options, and to nothing", () => {
    expect(tripPhoto([{ name: "A" }, { name: "B", photo: photo("b") }])?.name).toBe("b");
    expect(tripPhoto([{ name: "A", photo: { name: "" } }, "junk"])).toBeNull();
  });
});

describe("lastOpened", () => {
  it("is the last open from Your trips, else when the trip was made", () => {
    expect(lastOpened({ createdAt: "2026-12-01T00:00:00Z", openedAt: null })).toBe("2026-12-01T00:00:00Z");
    expect(lastOpened({ createdAt: "2026-12-01T00:00:00Z", openedAt: "2026-12-10T00:00:00Z" })).toBe("2026-12-10T00:00:00Z");
  });
});
