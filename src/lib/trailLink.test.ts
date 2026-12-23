import { describe, expect, it } from "vitest";
import { allTrailsUrl, hikeUrl, isAllTrailsUrl, isHike, isMapUrl, webUrl } from "./trailLink";

describe("isHike", () => {
  it("reads a hike from its tag or its name", () => {
    expect(isHike({ name: "Grand View Point", tags: ["hiking"] })).toBe(true);
    expect(isHike({ name: "Mist Trail to Vernal Fall" })).toBe(true);
    expect(isHike({ name: "Morning hike up Mt. Tallac" })).toBe(true);
    expect(isHike({ name: "Delicate Arch viewpoint", tags: ["nature"] })).toBe(false);
    expect(isHike({ name: "Shuttle to the trailhead", tags: ["transit"] })).toBe(false);
  });
});

describe("hike links", () => {
  it("tells a map search from a page about the place", () => {
    expect(isMapUrl("https://www.google.com/maps/search/?api=1&query=Delicate+Arch")).toBe(true);
    expect(isMapUrl("https://maps.app.goo.gl/abc")).toBe(true);
    expect(isMapUrl("https://www.google.com/search?q=Delicate+Arch")).toBe(false);
    expect(isMapUrl("https://www.recreation.gov/permits/4675310")).toBe(false);
    expect(isAllTrailsUrl("https://www.alltrails.com/trail/us/utah/delicate-arch-trail")).toBe(true);
    expect(isAllTrailsUrl("https://alltrails.com.evil.example/x")).toBe(false);
  });

  it("finds the trail on AllTrails by name and area", () => {
    const url = new URL(allTrailsUrl("Delicate Arch Trail", "Moab"));
    expect(url.hostname).toBe("duckduckgo.com");
    expect(url.searchParams.get("q")).toBe("\\site:alltrails.com Delicate Arch Trail Moab");
  });

  it("keeps the trail's own AllTrails page or a booking page, and replaces a map search", () => {
    const own = "https://www.alltrails.com/trail/us/utah/delicate-arch-trail";
    expect(hikeUrl(own, "Delicate Arch Trail", "Moab")).toBe(own);
    const guided = "https://www.getyourguide.com/s/?q=guided+hike+Moab";
    expect(hikeUrl(guided, "Guided canyon hike", "Moab")).toBe(guided);
    expect(hikeUrl("https://www.google.com/maps/search/?api=1&query=Delicate+Arch", "Delicate Arch Trail", "Moab"))
      .toBe(allTrailsUrl("Delicate Arch Trail", "Moab"));
    expect(hikeUrl(undefined, "Delicate Arch Trail", "Moab")).toBe(allTrailsUrl("Delicate Arch Trail", "Moab"));
  });
});

describe("webUrl", () => {
  it("treats a link that is not a web address as no link", () => {
    for (const bad of [undefined, "", "  ", "N/A", "TBD", "javascript:alert(1)", "mailto:a@b.co", "https://"]) {
      expect(webUrl(bad)).toBeUndefined();
    }
    expect(webUrl(" https://www.recreation.gov/permits/1 ")).toBe("https://www.recreation.gov/permits/1");
    expect(webUrl("www.alltrails.com/trail/us/utah/x")).toBe("https://www.alltrails.com/trail/us/utah/x");
  });

  it("never leaves a hike without a working link", () => {
    for (const bad of [undefined, "", "  ", "N/A", "javascript:alert(1)"]) {
      expect(hikeUrl(bad, "Delicate Arch Trail", "Moab")).toBe(allTrailsUrl("Delicate Arch Trail", "Moab"));
    }
  });
});
