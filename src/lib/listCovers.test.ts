import { afterEach, describe, expect, it, vi } from "vitest";
import { cachedListCover, listCoverKey, listCoverOption, lookUpListCovers, readListCovers } from "@/lib/listCovers";
import type { TripSummary } from "@/lib/tripLibrary";

const trip = (id: string, place: string, theme?: { name: string; tagline?: string }): TripSummary => ({
  id, title: place, place, when: "", photo: null, createdAt: "", openedAt: null, saved: true, shareToken: null,
  themes: theme ? [{ ...theme, emoji: "" }] : [], shareStatus: null, people: [], lastReplyAt: null,
} as unknown as TripSummary);

const photo = (id: string) => ({ name: `places/P/photos/${id}`, placeId: "P", attributions: [] });

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("list covers", () => {
  it("asks about a trip's first option in its place", () => {
    expect(listCoverOption(trip("t1", "Oaxaca, Mexico", { name: "Mezcal & Markets", tagline: "Slow days of food" })))
      .toEqual({ id: "t1", name: "Mezcal & Markets", tagline: "Slow days of food", place: "Oaxaca, Mexico" });
    expect(listCoverOption(trip("t2", "Oaxaca, Mexico"))?.name).toBe("Oaxaca, Mexico");
    expect(listCoverOption(trip("t3", " "))).toBeNull();
    expect(listCoverOption({ ...trip("t4", "Whistler, Canada"), when: "Aug 2027" })?.when).toBe("Aug 2027");
  });

  it("keeps found photos in this browser, in batches of six, and not misses", async () => {
    const trips = Array.from({ length: 8 }, (_, i) => trip(`t${i}`, `Place ${i}`, { name: `Option ${i}` }));
    const bodies: { options: { id: string }[] }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      bodies.push(body);
      return new Response(JSON.stringify({
        covers: body.options.map((o: { id: string }) => ({ id: o.id, photo: o.id === "t1" ? null : photo(o.id) })),
      }));
    }));
    const seen: string[] = [];
    await lookUpListCovers(trips, {}, photos => seen.push(...photos.keys()));
    expect(bodies.map(b => b.options.length)).toEqual([6, 2]);
    expect(seen).not.toContain("t1");
    expect(seen).toHaveLength(7);
    const cached = readListCovers();
    expect(cachedListCover(cached, trips[0])?.name).toBe("places/P/photos/t0");
    expect(cachedListCover(cached, trips[1])).toBeNull();
    // Found for the trip as it was: a renamed option is looked up again.
    expect(cachedListCover(cached, trip("t0", "Place 0", { name: "Renamed" }))).toBeNull();
    expect(listCoverKey(trips[0])).not.toBe(listCoverKey(trip("t0", "Place 0", { name: "Renamed" })));
  });
});
