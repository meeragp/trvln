import { describe, expect, it } from "vitest";
import { bedroomsFor, clampGroupSize, groupStayRange } from "./party";

describe("party", () => {
  it("clamps the head count to the slider's range", () => {
    expect(clampGroupSize(undefined)).toBe(4);
    expect(clampGroupSize(1)).toBe(2);
    expect(clampGroupSize(40)).toBe(12);
  });

  it("pairs friends up and lets a family share more", () => {
    expect(bedroomsFor("friends", 2)).toBe(1);
    expect(bedroomsFor("friends", 5)).toBe(3);
    expect(bedroomsFor("family", 3)).toBe(1);
    expect(bedroomsFor("family", 4)).toBe(2);
    expect(bedroomsFor("family", 6)).toBe(3);
  });

  it("scales the per-room band by bedrooms", () => {
    expect(groupStayRange(50, 100, 3)).toBe("$150–$300");
    expect(groupStayRange(200, null, 2)).toBe("$400+");
  });
});
