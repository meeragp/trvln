import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { AirportSelector, currentAirportValue, isKnownAirport } from "./AirportSelector";

describe("airport picker values", () => {
  it("stores a city whose airports share no code of their own by name, with its airports", () => {
    expect(isKnownAirport("San Francisco Bay Area (SFO, OAK, SJC)")).toBe(true);
    expect(isKnownAirport("Houston (IAH, HOU)")).toBe(true);
    // Metropolitan codes that belong to no single airport stay as they are.
    expect(isKnownAirport("NYC")).toBe(true);
  });

  it("reads the old Bay Area code as the Bay Area, never Orlando Sanford", () => {
    expect(currentAirportValue("SFB")).toBe("San Francisco Bay Area (SFO, OAK, SJC)");
    expect(isKnownAirport("SFB")).toBe(true);
    // HOU is Hobby on its own.
    expect(currentAirportValue("HOU")).toBe("HOU");
    expect(isKnownAirport("HOU")).toBe(true);
  });

  it("knows nothing it doesn't list", () => {
    expect(isKnownAirport("XYZ")).toBe(false);
  });
});

describe("choosing a city's airports", () => {
  it("sends the city with its airports, and shows it as chosen", async () => {
    // cmdk measures and scrolls its list; jsdom has neither.
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
    Element.prototype.scrollIntoView ??= () => {};
    const onChange = vi.fn();
    const { rerender } = render(<AirportSelector value="" onChange={onChange} />);
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.change(screen.getByPlaceholderText(/search by city/i), { target: { value: "Houston" } });
    fireEvent.click(await screen.findByText("All Houston Airports"));
    expect(onChange).toHaveBeenCalledWith("Houston (IAH, HOU)");
    rerender(<AirportSelector value="Houston (IAH, HOU)" onChange={onChange} />);
    expect(screen.getByRole("combobox")).toHaveTextContent("IAH·HOU");
    rerender(<AirportSelector value="SFB" onChange={onChange} />);
    expect(screen.getByRole("combobox")).toHaveTextContent("SFO·OAK·SJC");
  });
});
