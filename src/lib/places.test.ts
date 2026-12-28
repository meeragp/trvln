import { describe, expect, it } from "vitest";
import { addPlaces, MAX_PLACES, samePlace, tripPlaceName } from "./places";

describe("addPlaces", () => {
  it("keeps a lake or town when its country is already listed", () => {
    expect(addPlaces(["Peru"], ["Humantay Lake (near Cusco), Peru", "Lima, Peru"]))
      .toEqual(["Peru", "Humantay Lake (near Cusco), Peru", "Lima, Peru"]);
  });

  it("keeps a sight and the town it is by", () => {
    expect(addPlaces(["Huaraz, Peru"], ["Laguna 69, Huaraz, Peru"])).toHaveLength(2);
  });

  it("leaves out a country when somewhere in it was found, whichever came first", () => {
    expect(addPlaces([], ["Peru", "Paracas, Peru"])).toEqual(["Paracas, Peru"]);
    expect(addPlaces(["Paracas, Peru"], ["Peru"])).toEqual(["Paracas, Peru"]);
    expect(addPlaces([], ["Peru"])).toEqual(["Peru"]);
  });

  it("skips repeats and removed places, and stops at what the planner takes", () => {
    expect(addPlaces(["Laguna Parón (near Huaraz), Peru"], ["Laguna Paron, Peru"])).toHaveLength(1);
    expect(addPlaces([], ["Lima, Peru"], () => true)).toEqual([]);
    expect(addPlaces([], Array.from({ length: 30 }, (_, i) => `Place ${i}`))).toHaveLength(MAX_PLACES);
  });
});

it("tells two towns of one name apart", () => {
  expect(samePlace("Portland, Oregon", "Portland, Maine")).toBe(false);
  expect(samePlace("Portland, Oregon", "Portland")).toBe(true);
});

it("knows a lake by either way of writing it", () => {
  expect(samePlace("Humantay Lake (near Cusco), Peru", "Laguna Humantay, Peru")).toBe(true);
  expect(samePlace("Laguna 69, Peru", "Laguna Parón, Peru")).toBe(false);
});

it("names a trip of many stops by their country", () => {
  expect(tripPlaceName(["Laguna 69 (near Huaraz), Peru", "Lima, Peru", "Paracas, Peru"])).toBe("Peru");
  expect(tripPlaceName(["Lima, Peru", "La Paz, Bolivia", "Quito, Ecuador"])).toBe("Lima, Peru");
  expect(tripPlaceName([])).toBe("");
});
