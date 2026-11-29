import { describe, expect, it } from "vitest";
import { bedroomsFor, clampGroupSize, partySize, stayTotalRange } from "./party";

describe("party", () => {
  it("clamps the head count to the slider's range", () => {
    expect(clampGroupSize(undefined)).toBe(4);
    expect(clampGroupSize(1)).toBe(2);
    expect(clampGroupSize(20)).toBe(20);
    expect(clampGroupSize(40)).toBe(20);
  });

  it("pairs friends up and lets a family share more", () => {
    expect(bedroomsFor("friends", 2)).toBe(1);
    expect(bedroomsFor("friends", 5)).toBe(3);
    expect(bedroomsFor("family", 3)).toBe(1);
    expect(bedroomsFor("family", 4)).toBe(2);
    expect(bedroomsFor("family", 6)).toBe(3);
  });

  it("counts everyone going", () => {
    expect(partySize("solo", 9)).toBe(1);
    expect(partySize("couple", 9)).toBe(2);
    expect(partySize("friends", 9)).toBe(9);
    expect(partySize("", 9)).toBeNull();
  });

  it("totals the per-person stay rate", () => {
    expect(stayTotalRange(50, 100, 6)).toBe("$300–$600");
    expect(stayTotalRange(200, null, 2)).toBe("$400+");
  });
});
