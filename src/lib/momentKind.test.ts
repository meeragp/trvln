import { describe, expect, it } from "vitest";
import { kindFamily, momentKind, stopKind, titlePlace } from "./momentKind";

describe("momentKind", () => {
  it.each([
    ["New Year's Eve seafood dinner, Puerto Natales", "celebration"],
    ["Grey Glacier lookout and Lago Pehoe catamaran", "glacier"],
    ["Sandboarding, stargazing, Puritama thermal soak", "stars"],
    ["Dawn at the El Tatio geysers", "sunrise"],
    ["Sunset walk: Valle de la Luna, Muerte", "sunset"],
    ["Seafood lunch in the port", "food"],
    ["Penguin colony at Isla Magdalena", "wildlife"],
    ["Wine tasting in the Colchagua valley", "wine"],
    ["Inca ruins of Pisac", "culture"],
    ["Base of the Torres hike", "mountain"],
    ["Free afternoon", "explore"],
  ])("%s is %s", (title, kind) => {
    expect(momentKind(title)).toBe(kind);
  });
});

describe("titlePlace", () => {
  it("takes a short place after the last comma", () => {
    expect(titlePlace("New Year's Eve seafood dinner, Puerto Natales")).toBe("Puerto Natales");
    expect(titlePlace("Grey Glacier lookout")).toBeNull();
  });
});

describe("stopKind", () => {
  it("reads the name first, then the tags", () => {
    expect(stopKind({ name: "Sunset at Delicate Arch", tags: ["hiking"] })).toBe("sunset");
    expect(stopKind({ name: "Arches scenic drive", tags: ["photo-worthy", "nature"] })).toBe("mountain");
    expect(stopKind({ name: "Alfama", tags: ["walking", "cultural"] })).toBe("culture");
    expect(stopKind({ name: "Free afternoon" })).toBe("explore");
  });

  it("groups kinds into families", () => {
    expect(kindFamily("wine")).toBe("food");
    expect(kindFamily("sunset")).toBe("outdoors");
    expect(kindFamily("boat")).toBe("water");
    expect(kindFamily("market")).toBe("culture");
  });
});
