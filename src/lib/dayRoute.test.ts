import { describe, it, expect } from "vitest";
import { buildDayStops, describeLeg, directionsUrl, formatDistance, regraftCoords, routeSegments, splitFarStops, edgeAnchor } from "./dayRoute";
import { makeItinerary } from "@/test/fixtures/itinerary";
import { mergeEditedItinerary } from "./itineraryEdit";

describe("buildDayStops", () => {
  it("orders a day as breakfast → morning → lunch → afternoon → evening → dinner", () => {
    const day = makeItinerary().days[0];
    const stops = buildDayStops(day, 0);
    expect(stops.map(s => s.name)).toEqual([
      "Moab Diner",
      "Arrive and check in",
      "Quesadilla Mobilla",
      "Arches scenic drive",
      "Sunset at Delicate Arch viewpoint",
      "Desert Bistro",
    ]);
    expect(stops.map(s => s.number)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(stops[0]).toMatchObject({ kind: "dining", key: "d0-p0-dine0", periodLabel: "Morning" });
    expect(stops[1]).toMatchObject({ kind: "activity", key: "d0-p0-a0" });
  });

  it("counts only the primary meal as a stop", () => {
    const day = makeItinerary().days[0];
    day.periods[0].dining!.push({ name: "Backup café", description: "", isPrimary: false });
    expect(buildDayStops(day, 0).filter(s => s.periodIdx === 0).map(s => s.name))
      .toEqual(["Moab Diner", "Arrive and check in"]);
  });

  it("drops the pin of an item the traveler replaced, keeping its new name", () => {
    const day = makeItinerary().days[0];
    day.periods[0].activities[0].coords = { lat: 38.57, lng: -109.55 };
    const stops = buildDayStops(day, 0, {
      replaced: new Set(["d0-p0-a0"]),
      names: { "d0-p0-a0": "Coffee at the lodge" },
    });
    expect(stops[1]).toMatchObject({ name: "Coffee at the lodge", coords: undefined });
  });
});

describe("legs", () => {
  const a = { lat: 38.5733, lng: -109.5498 };
  const nearby = { lat: 38.5775, lng: -109.5498 }; // ~470 m north

  it("presents a short hop as a walk with a time estimate", () => {
    const leg = describeLeg(a, nearby, false);
    expect(leg.walkable).toBe(true);
    expect(leg.label).toMatch(/^\d+ m · ~\d+ min walk$/);
    expect(leg.directionsUrl).toContain("travelmode=walking");
  });

  it("does not call a 20 km leg a walk", () => {
    const far = { lat: 38.75, lng: -109.55 };
    const leg = describeLeg(a, far, false);
    expect(leg.walkable).toBe(false);
    expect(leg.label).toBe("20 km");
    expect(leg.directionsUrl).not.toContain("travelmode");
  });

  it("formats miles for imperial locales", () => {
    expect(formatDistance(1.609, true)).toBe("1.0 mi");
    expect(formatDistance(0.4, false)).toBe("400 m");
    // Under a tenth of a mile, feet: "< 0.1 mi" tells a walker nothing.
    expect(formatDistance(0.09, true)).toBe("300 ft");
  });

  it("passes place ids to Google Maps when known", () => {
    const url = directionsUrl({ ...a, placeId: "A1" }, { ...nearby, placeId: "B2" }, true);
    const q = new URL(url).searchParams;
    expect(q.get("origin")).toBe("38.5733,-109.5498");
    expect(q.get("origin_place_id")).toBe("A1");
    expect(q.get("destination_place_id")).toBe("B2");
  });
});

describe("coordinates through a whole-itinerary edit", () => {
  it("re-attaches pins to stops whose name survived, and leaves new stops unpinned", () => {
    const previous = makeItinerary();
    previous.days[0].periods[1].activities[0].coords = { lat: 38.68, lng: -109.57 };
    previous.days[0].periods[2].dining![0].coords = { lat: 38.57, lng: -109.55 };

    const edited = makeItinerary();
    edited.days[0].periods[2].dining![0] = { name: "New dinner spot", description: "", isPrimary: true };
    const merged = mergeEditedItinerary(JSON.stringify(edited), previous)!;

    expect(merged.days[0].periods[1].activities[0].coords).toEqual({ lat: 38.68, lng: -109.57 });
    expect(merged.days[0].periods[2].dining![0].coords).toBeUndefined();
  });

  it("is a no-op for itineraries made before the map", () => {
    const data = makeItinerary();
    expect(regraftCoords(data, makeItinerary())).toBe(data);
  });
});

describe("routeSegments", () => {
  const day = () => makeItinerary().days[0];
  const pin = (lat: number) => ({ lat, lng: -109.55 });

  it("draws one line when every stop is pinned", () => {
    const d = day();
    d.periods.forEach((p, i) => {
      p.activities[0].coords = pin(38.1 + i);
      p.dining![0].coords = pin(38.5 + i);
    });
    const segs = routeSegments(buildDayStops(d, 0));
    expect(segs).toHaveLength(1);
    expect(segs[0]).toHaveLength(6);
  });

  it("breaks the line at an unpinned stop instead of drawing past it", () => {
    // Stops in order: 1 diner, 2 arrive, 3 lunch, 4 drive, 5 sunset, 6 dinner.
    const d = day();
    d.periods[0].dining![0].coords = pin(38.1);     // 1
    d.periods[0].activities[0].coords = pin(38.2);  // 2
    // 3 (lunch) unpinned
    d.periods[1].activities[0].coords = pin(38.4);  // 4
    d.periods[2].activities[0].coords = pin(38.5);  // 5
    d.periods[2].dining![0].coords = pin(38.6);     // 6
    const segs = routeSegments(buildDayStops(d, 0));
    expect(segs.map(s => s.map(c => c.lat))).toEqual([[38.1, 38.2], [38.4, 38.5, 38.6]]);
  });

  it("draws no line between pins that are never adjacent", () => {
    // Pins on 1, 4 and 6 only: meals pinned, activities between them not.
    const d = day();
    d.periods[0].dining![0].coords = pin(38.1);
    d.periods[1].activities[0].coords = pin(38.4);
    d.periods[2].dining![0].coords = pin(38.6);
    expect(routeSegments(buildDayStops(d, 0))).toEqual([]);
  });
});

describe("skipping closed stops", () => {
  it("numbers the day without them, and lets a closed lunch's alternative stand in", () => {
    const data = makeItinerary();
    data.days[0].periods[1].dining!.push({ name: "Moab Brewery", description: "Pub lunch.", isPrimary: false });
    const stops = buildDayStops(data.days[0], 0, { skip: new Set(["d0-p1-dine0", "d0-p0-a0"]) });
    expect(stops.map(s => s.name)).toEqual([
      "Moab Diner", "Moab Brewery", "Arches scenic drive", "Sunset at Delicate Arch viewpoint", "Desert Bistro",
    ]);
    expect(stops.map(s => s.number)).toEqual([1, 2, 3, 4, 5]);
  });
  it("gives a closed meal with no alternative no stop", () => {
    const stops = buildDayStops(makeItinerary().days[0], 0, { skip: new Set(["d0-p1-dine0"]) });
    expect(stops.map(s => s.name)).not.toContain("Quesadilla Mobilla");
  });
});

describe("splitFarStops", () => {
  const at = (lat: number, lng: number) => ({ coords: { lat, lng } });
  it("leaves the airport out of a Montréal day's cluster", () => {
    const bagel = at(45.5226, -73.6033), hotel = at(45.5004, -73.5745), market = at(45.5363, -73.6147);
    const lunch = at(45.5187, -73.5794), airport = at(45.4706, -73.7408);
    const { near, far } = splitFarStops([bagel, hotel, market, lunch, airport, { coords: undefined }]);
    expect(near).toEqual([bagel, hotel, market, lunch]);
    expect(far).toEqual([airport]);
  });
  it("leaves the airport out even when two stops are pinned there", () => {
    const bagel = at(45.5226, -73.6033), hotel = at(45.5004, -73.5745), market = at(45.5363, -73.6147);
    const lunch = at(45.5187, -73.5794), bus = at(45.4706, -73.7408), flight = at(45.4706, -73.7408);
    expect(splitFarStops([bagel, hotel, market, lunch, bus, flight]).far).toEqual([bus, flight]);
  });
  it("keeps everything when there is no cluster to frame", () => {
    const a = at(45.5, -73.57), b = at(45.47, -73.74);
    expect(splitFarStops([a, b]).far).toEqual([]);
  });
  it("keeps a day that is spread out on purpose", () => {
    // Three stops a few km apart along a coast: nothing is "far".
    const stops = [at(38.57, -109.55), at(38.6858, -109.5374), at(38.7436, -109.4993)];
    expect(splitFarStops(stops).far).toEqual([]);
  });
});

describe("edgeAnchor", () => {
  it("is in view inside the padded frame", () => {
    expect(edgeAnchor(400, 300, { x: 200, y: 150 }, 20)).toMatchObject({ inView: true });
  });
  it("sits on the edge toward a point off to the west", () => {
    const a = edgeAnchor(400, 300, { x: -600, y: 150 }, 20);
    expect(a).toMatchObject({ inView: false, x: 20, y: 150 });
    expect(Math.abs(a.angle)).toBe(180);
  });
  it("sits on the nearer edge toward a point off to the south-west", () => {
    const a = edgeAnchor(400, 300, { x: 0, y: 1150 }, 20);
    expect(a.inView).toBe(false);
    expect(a.y).toBeCloseTo(280);
    expect(a.x).toBeCloseTo(200 - 200 * (130 / 1000));
  });
});
