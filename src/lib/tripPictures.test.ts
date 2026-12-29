import { describe, expect, it } from "vitest";
import { makeItinerary } from "@/test/fixtures/itinerary";
import { mergeEditedItinerary, buildEditableItinerary } from "@/lib/itineraryEdit";
import {
  applyTripPictures, buildPicturesRequest, coverPhoto, dayPictureFor, momentsFor, momentTarget, needsPictures,
  photoSrc, readPicturesResponse, type PicturesResponse,
  coverKey, coverOption, needsCover, tripMonth, variantCover, OLDEST_KEPT_VERSION, PICTURES_VERSION,
} from "@/lib/tripPictures";
import type { PlacePhoto } from "@/types/itinerary";

const photo = (id: string): PlacePhoto => ({
  name: `places/P${id}/photos/${id}`,
  placeId: `P${id}`,
  attributions: [{ displayName: "Ana" }],
});

const answer = (): PicturesResponse => ({
  moments: [
    { title: "Sunrise at Delicate Arch", effort: "5:30am start · 3 miles round trip", photo: photo("arch") },
    { title: "Canyonlands trails", effort: "Full day on foot", photo: null },
    { title: "Dark-sky stargazing", effort: "Late night", photo: photo("stars") },
  ],
  days: [
    { dayNumber: 1, effort: "Flights + 2h drive", photo: null, travel: { from: "Home", to: "Moab", mode: "flight" } },
    { dayNumber: 2, effort: "Full day on foot · hot", photo: photo("mesa"), travel: null },
  ],
});

const withPictures = () => {
  const data = makeItinerary();
  return applyTripPictures(data, buildPicturesRequest(data), answer());
};

describe("trip pictures", () => {
  it("a trip without pictures needs them; once applied it does not", () => {
    const data = makeItinerary();
    expect(needsPictures(data)).toBe(true);
    expect(needsPictures(withPictures())).toBe(false);
  });

  it("asks with the highlights, each day's stops, and the middle of the trip's pins", () => {
    const data = makeItinerary();
    data.days[0].periods[0].activities[0].coords = { lat: 38.5, lng: -109.5 };
    const request = buildPicturesRequest(data);
    expect(request.destination).toBe("Moab, Utah");
    expect(request.highlights).toEqual(data.summary.highlights);
    expect(request.days.map(d => d.title)).toEqual(data.days.map(d => d.title));
    expect(request.days[0].stops.length).toBeGreaterThan(0);
    expect(request.near).toEqual({ lat: 38.5, lng: -109.5 });
  });

  it("shows moments only for the highlights they were made from", () => {
    const data = withPictures();
    expect(momentsFor(data)?.map(m => m.title)).toEqual(["Sunrise at Delicate Arch", "Canyonlands trails", "Dark-sky stargazing"]);
    const edited = { ...data, summary: { ...data.summary, highlights: ["Something new"] } };
    expect(momentsFor(edited)).toBeNull();
    expect(needsPictures(edited)).toBe(true);
  });

  it("matches a day's picture by the title it was made for", () => {
    const data = withPictures();
    expect(dayPictureFor(data, data.days[1])?.photo?.name).toBe("places/Pmesa/photos/mesa");
    expect(dayPictureFor(data, data.days[0])?.travel).toEqual({ from: "Home", to: "Moab", mode: "flight" });
    const retitled = { ...data.days[1], title: "A different day" };
    expect(dayPictureFor(data, retitled)).toBeNull();
  });

  it("covers the trip with its first moment's photo", () => {
    expect(coverPhoto(withPictures())?.name).toBe("places/Parch/photos/arch");
    expect(coverPhoto(makeItinerary())).toBeNull();
  });

  it("counts a day the answer skipped as looked up, so it is not asked about forever", () => {
    const data = makeItinerary();
    const found = answer();
    found.days = [found.days[0]];
    const next = applyTripPictures(data, buildPicturesRequest(data), found);
    expect(needsPictures(next)).toBe(false);
    expect(dayPictureFor(next, next.days[1])?.photo).toBeUndefined();
  });

  it("keeps only answers with the shape the page draws", () => {
    expect(readPicturesResponse({ moments: [], days: [] })).toEqual({ moments: [], days: [] });
    expect(readPicturesResponse({ error: "x" })).toBeNull();
    const read = readPicturesResponse({
      moments: [
        { title: "Ok", effort: "Easy", photo: { name: "https://evil.example/a.jpg", placeId: "x", attributions: [] } },
        { title: "", effort: "dropped" },
      ],
      days: [{ dayNumber: 1, travel: { from: "A", to: "B", mode: "teleport" } }],
    });
    expect(read?.moments).toEqual([{ title: "Ok", effort: "Easy", photo: null }]);
    expect(read?.days[0].travel).toBeNull();
  });

  it("never sends pictures to the edit model, and keeps them through an edit", () => {
    const data = withPictures();
    const sent = JSON.parse(buildEditableItinerary({ content: JSON.stringify(data), structuredData: data }));
    expect(sent.pictures).toBeUndefined();
    const merged = mergeEditedItinerary(JSON.stringify(sent), data);
    expect(merged?.pictures).toEqual(data.pictures);
  });

  it("names each day's meals apart from its stops", () => {
    const request = buildPicturesRequest(makeItinerary());
    expect(request.days[0].meals).toEqual(["Moab Diner", "Quesadilla Mobilla", "Desert Bistro"]);
    expect(request.days[0].stops).not.toContain("Moab Diner");
  });

  it("keeps where a moment is planned only when the answer gives a day", () => {
    const read = readPicturesResponse({
      moments: [
        { title: "Sunrise", dayNumber: 2, stop: "Mesa Arch sunrise" },
        { title: "Stars", stop: "Stargazing at Dead Horse Point" },
        { title: "Odd", dayNumber: "2" },
      ],
      days: [],
    });
    expect(read?.moments.map(m => [m.dayNumber, m.stop])).toEqual([[2, "Mesa Arch sunrise"], [undefined, undefined], [undefined, undefined]]);
  });

  it("links a moment to its day and stop, a meal included", () => {
    const data = makeItinerary();
    expect(momentTarget(data, { title: "Sunrise", dayNumber: 2, stop: "mesa arch sunrise" })).toEqual({ dayIdx: 1, stopKey: "d1-p0-a0" });
    expect(momentTarget(data, { title: "Dinner", dayNumber: 1, stop: "Desert Bistro" })).toEqual({ dayIdx: 0, stopKey: "d0-p2-dine0" });
    // The day as a whole, or a stop an edit has since removed: the day.
    expect(momentTarget(data, { title: "Day two", dayNumber: 2 })).toEqual({ dayIdx: 1 });
    expect(momentTarget(data, { title: "Gone", dayNumber: 2, stop: "Fiery Furnace" })).toEqual({ dayIdx: 1 });
    // No day, or a day the trip no longer has: nowhere to go.
    expect(momentTarget(data, { title: "Unplaced" })).toBeNull();
    expect(momentTarget(data, { title: "Day nine", dayNumber: 9 })).toBeNull();
  });

  it("loads a photo through the place-photo function by its name, with what finds it again once that expires", () => {
    expect(photoSrc({ ...photo("arch"), width: 1600, height: 1000 }, 400)).toBe(
      "http://localhost:54321/functions/v1/place-photo?name=places%2FParch%2Fphotos%2Farch&w=400&pw=1600&ph=1000&by=Ana",
    );
  });
});

describe("trip option covers", () => {
  const variant = { id: "v1", name: "Baja Desert Coast", tagline: "Whales and desert islands", destination: ["La Paz, Mexico"] };

  it("asks about an option with no photo, from its own place or the trip's", () => {
    expect(needsCover(variant)).toBe(true);
    expect(coverOption(variant, "Mexico")).toEqual({ id: "v1", name: "Baja Desert Coast", tagline: "Whales and desert islands", place: "La Paz, Mexico" });
    expect(coverOption({ id: "v2", name: "Food crawl" }, "Lisbon, Portugal")?.place).toBe("Lisbon, Portugal");
    expect(coverOption({ id: "v3", name: "Food crawl" }, "")).toBeNull();
  });

  it("says when the trip is, so the cover fits its season", () => {
    expect(coverOption(variant, "Mexico", "August")?.when).toBe("August");
    expect(tripMonth(new Date(2027, 7, 3), new Date(2027, 7, 9))).toBe("August");
    expect(tripMonth(new Date(2027, 7, 28), new Date(2027, 8, 4))).toBe("August–September");
    expect(tripMonth(undefined, undefined, " October ")).toBe("October");
    expect(tripMonth(undefined, undefined, "")).toBeUndefined();
  });

  it("no longer counts a cover found before the month was asked about", () => {
    const old = { ...variant, cover: { for: JSON.stringify([variant.name, variant.tagline]), photo: photo("ski") } };
    expect(variantCover(old)).toBeNull();
    expect(needsCover(old)).toBe(true);
  });

  it("keeps a looked-up cover first, even once the trip has its own photos", () => {
    const own = photo("own");
    const looked = { ...variant, cover: { for: coverKey(variant), photo: own } };
    expect(variantCover(looked)).toBe(own);
    expect(needsCover(looked)).toBe(false);
    // Looked up and nothing found: asked again on a later visit.
    const none = { ...variant, cover: { for: coverKey(variant), photo: null } };
    expect(needsCover(none)).toBe(true);
    expect(variantCover(none)).toBeNull();
  });

  it("ignores a cover found for another option with the same id", () => {
    const other = { ...variant, cover: { for: coverKey({ name: "High Desert Haven" }), photo: photo("wrong") } };
    expect(variantCover(other)).toBeNull();
    expect(needsCover(other)).toBe(true);
    // Covers saved before they were marked count as another option's.
    expect(needsCover({ ...variant, cover: { photo: photo("old") } })).toBe(true);
  });
});

describe("pictures made the old way", () => {
  it("are not shown and are looked up again", () => {
    const data = makeItinerary();
    const request = buildPicturesRequest(data);
    const fresh = applyTripPictures(data, request, {
      moments: request.highlights.map(h => ({ title: h, photo: photo("m") })),
      days: request.days.map(d => ({ dayNumber: d.dayNumber, photo: photo(`d${d.dayNumber}`) })),
    });
    expect(fresh.pictures?.version).toBe(PICTURES_VERSION);
    expect(needsPictures(fresh)).toBe(false);
    const old = { ...fresh, pictures: { ...fresh.pictures!, version: undefined } };
    expect(momentsFor(old)).toBeNull();
    expect(coverPhoto(old)).toBeNull();
    expect(needsPictures(old)).toBe(true);
  });

  it("are kept, not paid for again, when only the photo picking has improved since", () => {
    const fresh = withPictures();
    const at = (version: number) => ({ ...fresh, pictures: { ...fresh.pictures!, version } });
    expect(needsPictures(at(OLDEST_KEPT_VERSION))).toBe(false);
    expect(momentsFor(at(OLDEST_KEPT_VERSION))).toHaveLength(3);
    expect(coverPhoto(at(OLDEST_KEPT_VERSION))?.name).toBe("places/Parch/photos/arch");
    expect(needsPictures(at(OLDEST_KEPT_VERSION - 1))).toBe(true);
  });

  it("are not asked for on every visit when a highlight or title is long, or the trip is", () => {
    const data = makeItinerary();
    data.summary.highlights = ["x".repeat(320), "Short one"];
    data.days = Array.from({ length: 34 }, (_, i) => ({ ...data.days[0], dayNumber: i + 1, title: `${i} ${"y".repeat(220)}` }));
    const request = buildPicturesRequest(data);
    expect(request.highlights[0]).toHaveLength(300);
    expect(request.days).toHaveLength(30);
    const next = applyTripPictures(data, request, {
      moments: [{ title: "Long", photo: photo("m") }],
      days: [{ dayNumber: 1, photo: photo("d") }],
    });
    expect(needsPictures(next)).toBe(false);
    expect(momentsFor(next)).toHaveLength(1);
    expect(dayPictureFor(next, next.days[0])?.photo?.name).toBe("places/Pd/photos/d");
  });
});
