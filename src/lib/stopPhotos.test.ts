import { describe, expect, it } from "vitest";
import { makeItinerary } from "@/test/fixtures/itinerary";
import { buildEditableItinerary, mergeEditedItinerary } from "@/lib/itineraryEdit";
import { applyTripPictures, buildPicturesRequest } from "@/lib/tripPictures";
import { applyStopPhotos, buildStopPhotosRequest, readStopPhotos, stopPhotoFor } from "./stopPhotos";

const photo = (id: string) => ({ name: `places/${id}/photos/a`, placeId: id, attributions: [] });

const trip = () => {
  const data = makeItinerary();
  const [morning, afternoon] = data.days[0].periods;
  const at = (placeId: string) => ({ lat: 38, lng: -109, placeId });
  morning.activities[0].coords = at("checkin");
  morning.dining![0].coords = at("diner");
  afternoon.activities[0].coords = at("arches");
  return applyTripPictures(data, buildPicturesRequest(data), {
    moments: [], days: [{ dayNumber: 1, photo: photo("hero") }],
  });
};

describe("stop photos", () => {
  it("asks about mapped places, not errands, and names the photos already used", () => {
    const request = buildStopPhotosRequest(trip(), 0)!;
    expect(request.stops.map(s => s.placeId)).toEqual(["diner", "arches"]);
    expect(request.stops[0].label).toBe("Breakfast: Moab Diner");
    expect(request.avoid).toEqual(["places/hero/photos/a"]);
  });

  it("waits for the trip's own pictures", () => {
    expect(buildStopPhotosRequest({ ...trip(), pictures: undefined }, 0)).toBeNull();
  });

  it("asks once: a place with no good photo is remembered", () => {
    const data = trip();
    const request = buildStopPhotosRequest(data, 0)!;
    const found = readStopPhotos({ photos: { diner: null, arches: photo("arches"), other: photo("other") } }, request)!;
    expect(Object.keys(found).sort()).toEqual(["arches", "diner"]);
    const next = applyStopPhotos(data, found);
    // Saved, closed and opened again.
    expect(buildStopPhotosRequest(JSON.parse(JSON.stringify(next)), 0)).toBeNull();
    expect(stopPhotoFor(next, next.days[0].periods[1].activities[0].coords)?.placeId).toBe("arches");
  });

  it("are kept through an edit, and out of the edit model's sight", () => {
    const data = applyStopPhotos(trip(), { arches: photo("arches") });
    const sent = buildEditableItinerary({ content: "", structuredData: data });
    expect(sent).not.toContain("stopPhotos");
    expect(mergeEditedItinerary(sent, data)?.stopPhotos).toEqual(data.stopPhotos);
  });
});
