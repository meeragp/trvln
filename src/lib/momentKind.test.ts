import { describe, expect, it } from "vitest";
import { momentKind, titlePlace } from "./momentKind";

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
