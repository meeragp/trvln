import { describe, expect, it } from "vitest";
import { crewLine, defaultTab, namesList, normalizeTripRow, sectionsFor, tabCounts, type TripSummary } from "./tripLibrary";

const trip = (over: Partial<TripSummary>): TripSummary => ({
  id: over.id ?? "t",
  title: "Oaxaca, Mexico · Dec 2026",
  createdAt: "2026-12-14T00:00:00Z",
  saved: false,
  shareToken: null,
  themes: [],
  shareStatus: null,
  people: [],
  lastReplyAt: null,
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
      createdAt: "2026-12-14T00:00:00Z",
      saved: false,
      shareToken: null,
      themes: [{ name: "Salt & Stars", emoji: "✨" }],
      shareStatus: "live",
      people: [{ name: "Ana", weighedIn: true }, { name: "Ben", weighedIn: false }],
      lastReplyAt: null,
    });
  });

  it("treats a row without the saved column as saved (older rows were all explicit saves)", () => {
    expect(normalizeTripRow({ id: "a", title: "x" })?.saved).toBe(true);
    expect(normalizeTripRow({ id: "a", title: "x", share_status: "weird" })?.shareStatus).toBeNull();
    expect(normalizeTripRow(null)).toBeNull();
    expect(normalizeTripRow({ title: "no id" })).toBeNull();
  });
});

describe("sectionsFor", () => {
  const saved = trip({ id: "saved", saved: true });
  const shared = trip({ id: "shared", shareStatus: "live" });
  const both = trip({ id: "both", saved: true, shareStatus: "off" });
  const history = trip({ id: "history" });
  const all = [saved, shared, both, history];

  it("splits each tab", () => {
    expect(sectionsFor(all, "saved").main.map(t => t.id)).toEqual(["saved", "both"]);
    expect(sectionsFor(all, "shared").main.map(t => t.id)).toEqual(["shared", "both"]);
    const everything = sectionsFor(all, "all");
    expect(everything.main.map(t => t.id)).toEqual(["saved", "shared", "both"]);
    expect(everything.history.map(t => t.id)).toEqual(["history"]);
  });

  it("counts and picks a starting tab", () => {
    expect(tabCounts(all)).toEqual({ saved: 2, shared: 2, all: 4 });
    expect(defaultTab(all)).toBe("saved");
    expect(defaultTab([history, shared])).toBe("all");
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
