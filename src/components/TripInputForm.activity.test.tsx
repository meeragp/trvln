import { useState } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TripInputForm, type TripPreferences } from "./TripInputForm";

const start = {
  media: [], cities: [], budgetAccommodation: 50, budgetFlight: 50, dateFlexibility: "anytime",
  durationFlexibility: "1-week", durationDays: 7, noFlight: false, departureCity: "", flightDirectness: "short-layover",
  atmosphere: [], adventureLevel: "active", guidedPreference: "some-guided", foodDrink: [], interests: [], additionalNotes: "",
} as TripPreferences;

let current: TripPreferences;
function Form() {
  const [prefs, setPrefs] = useState(start);
  current = prefs;
  return <TripInputForm preferences={prefs} onPreferencesChange={setPrefs} onGenerate={() => {}} isGenerating={false} />;
}

describe("the activity slider", () => {
  beforeAll(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    window.scrollTo = () => {};
  });

  it("shows only while Active is picked, and sets how hard the activities are", () => {
    render(<Form />);
    fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
    fireEvent.click(screen.getByRole("button", { name: /Continue/ }));

    const slider = screen.getByRole("slider", { name: "How hard should the activities be?" });
    // A trip saved before the slider existed starts in the middle
    expect(slider.getAttribute("aria-valuetext")).toMatch(/^Moderate/);
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(current.activityLevel).toBe("hard");
    expect(slider.getAttribute("aria-valuetext")).toMatch(/^Hard/);

    fireEvent.click(screen.getByRole("button", { name: "Relaxed" }));
    expect(screen.queryByRole("slider")).toBeNull();
    // Coming back to Active keeps the answer
    fireEvent.click(screen.getByRole("button", { name: "Active" }));
    expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toMatch(/^Hard/);
  });
});
