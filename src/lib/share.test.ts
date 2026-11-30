import { describe, expect, it } from "vitest";
import { isShareToken, normalizeSharedTrip, sanitizeDeep, shareableVariants, shareUrlFor } from "./share";
import { makeItinerary } from "@/test/fixtures/itinerary";

describe("shareUrlFor", () => {
  it("builds a unique path per token", () => {
    expect(shareUrlFor("a".repeat(32), "https://example.com")).toBe(`https://example.com/trip/${"a".repeat(32)}`);
  });
});

describe("isShareToken", () => {
  it("accepts 32 lowercase hex chars only", () => {
    expect(isShareToken("0123456789abcdef0123456789abcdef")).toBe(true);
    expect(isShareToken("0123456789abcdef")).toBe(false);
    expect(isShareToken("0123456789ABCDEF0123456789ABCDEF")).toBe(false);
    expect(isShareToken(undefined)).toBe(false);
  });
});

describe("sanitizeDeep", () => {
  it("neutralises script URLs in fields and markdown links", () => {
    const out = sanitizeDeep({
      bookingUrl: " JavaScript:alert(1)",
      ok: "https://example.com",
      md: "See [here](javascript:alert(1)) and [there](https://x.y)",
      list: ["data:text/html,hi", 3, null],
    });
    expect(out).toEqual({
      bookingUrl: "#",
      ok: "https://example.com",
      md: "See [here](#)) and [there](https://x.y)",
      list: ["#", 3, null],
    });
  });
});

describe("normalizeSharedTrip", () => {
  it("keeps only variants with something to show", () => {
    const trip = normalizeSharedTrip({
      title: "Lisbon",
      created_at: "2026-11-01",
      variants: [
        { id: "a", name: "Food", emoji: "🍷", content: "x", structuredData: makeItinerary() },
        { id: "b", name: "Beach", emoji: "🏖️", content: "" },
      ],
      preferences: { cities: ["Lisbon"] },
    });
    expect(trip?.variants.map(v => v.id)).toEqual(["a"]);
    expect(trip?.variants[0].structuredData).toBeDefined();
  });

  it("drops structured data that would crash the view", () => {
    const trip = normalizeSharedTrip({
      title: "x",
      variants: [{ id: "a", name: "A", emoji: "", content: "plain text", structuredData: { days: "nope" } }],
    });
    expect(trip?.variants[0].structuredData).toBeUndefined();
    expect(trip?.variants[0].content).toBe("plain text");
  });

  it("passes locked content through as locked — the viewer gets the sharer's access", () => {
    const data = makeItinerary();
    data.access = { tier: "preview_primary", lockedDayCount: 1, lockedBookingCounts: { high: 0, medium: 2, low: 1 } };
    data.days[data.days.length - 1] = { ...data.days[data.days.length - 1], periods: [], locked: true };
    const trip = normalizeSharedTrip({ title: "x", variants: [{ id: "a", name: "A", emoji: "", content: "{}", structuredData: data }] });
    expect(trip?.variants[0].structuredData?.access?.lockedDayCount).toBe(1);
    expect(trip?.variants[0].structuredData?.days.at(-1)?.locked).toBe(true);
  });

  it("rejects non-objects", () => {
    expect(normalizeSharedTrip(null)).toBeNull();
    expect(normalizeSharedTrip("x")).toBeNull();
  });
});

describe("shareableVariants", () => {
  const done = { id: "a", content: "full A", structuredData: { x: 1 } };
  const writing = { id: "b", content: "half of B", structuredData: { x: 2 } };

  it("shares finished styles and leaves out one still generating", () => {
    expect(shareableVariants([done, writing], { b: true }, null)).toEqual([
      done,
      { id: "b", content: "", structuredData: undefined },
    ]);
  });

  it("keeps what the link already had for a style being regenerated", () => {
    const sharedB = { id: "b", content: "old B", structuredData: { x: 0 } };
    expect(shareableVariants([done, writing], { b: true }, [done, sharedB])).toEqual([done, sharedB]);
  });

  it("passes everything through once generation settles", () => {
    expect(shareableVariants([done, writing], { b: false }, null)).toEqual([done, writing]);
  });
});
