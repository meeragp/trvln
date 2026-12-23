import { it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { StructuredItinerary } from "./StructuredItinerary";
import { makeItinerary } from "@/test/fixtures/itinerary";

// What a tab left open across a deploy sees: the map's file is gone.
vi.mock("./DayMap", () => ({
  get default() {
    throw new Error("Failed to fetch dynamically imported module");
  },
}));

afterEach(() => vi.restoreAllMocks());

it("keeps the day on screen when the map's file can't be fetched", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const data = makeItinerary();
  data.days[0].periods[0].activities[0].coords = { lat: 38.576, lng: -109.551 };
  render(<StructuredItinerary data={data} />);
  fireEvent.click(screen.getByRole("button", { name: /^Days \(/ }));

  expect(await screen.findByText("The map couldn't load.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Reload the page" })).toBeInTheDocument();
  expect(screen.getByText("Arrive and check in")).toBeInTheDocument();
});
