import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { makeItinerary } from "@/test/fixtures/itinerary";

const rpc = vi.fn();
vi.mock("@/lib/supabase", () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args) },
  functionHeaders: async () => ({}),
}));
vi.mock("@/components/DayMap", () => ({ default: () => null }));

import SharedTrip from "./SharedTrip";

const TOKEN = "0123456789abcdef0123456789abcdef";
const renderAt = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes><Route path="/trip/:token" element={<SharedTrip />} /></Routes>
  </MemoryRouter>,
);

const lockedTrip = () => {
  const data = makeItinerary();
  data.access = { tier: "preview_primary", lockedDayCount: 1, lockedBookingCounts: { high: 0, medium: 0, low: 0 } };
  data.days[0] = { ...data.days[0], periods: [], locked: true };
  return data;
};

describe("shared trip page", () => {
  beforeEach(() => rpc.mockReset());

  it("loads the trip by its token", async () => {
    rpc.mockResolvedValue({
      data: { title: "Moab · Oct 2026", variants: [{ id: "a", name: "Desert", emoji: "🏜️", content: "{}", structuredData: makeItinerary() }], preferences: {} },
      error: null,
    });
    renderAt(`/trip/${TOKEN}`);
    expect(await screen.findByRole("heading", { name: "Moab · Oct 2026" })).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith("get_shared_trip", { p_token: TOKEN });
  });

  it("is view-only: no feedback or edit controls", async () => {
    rpc.mockResolvedValue({
      data: { title: "x", variants: [{ id: "a", name: "Desert", emoji: "", content: "{}", structuredData: makeItinerary() }] },
      error: null,
    });
    renderAt(`/trip/${TOKEN}`);
    await screen.findByRole("heading", { name: "x" });
    fireEvent.click(screen.getByRole("button", { name: /^Days \(/ }));
    expect(screen.queryByTitle("Keep this")).not.toBeInTheDocument();
    expect(screen.queryByTitle("Request a change")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Edit the itinerary")).not.toBeInTheDocument();
  });

  it("keeps the sharer's locks — the viewer can't unlock them", async () => {
    rpc.mockResolvedValue({
      data: { title: "x", variants: [{ id: "a", name: "Desert", emoji: "", content: "{}", structuredData: lockedTrip() }] },
      error: null,
    });
    renderAt(`/trip/${TOKEN}`);
    await screen.findByRole("heading", { name: "x" });
    fireEvent.click(screen.getByRole("button", { name: /^Days \(/ }));
    fireEvent.click(screen.getByRole("button", { name: /Locked on this trip/ }));
    expect(await screen.findByText(/hasn't unlocked it in full/)).toBeInTheDocument();
    expect(screen.queryByText(/Unlock for \$5/)).not.toBeInTheDocument();
  });

  it("says so when the link is off", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    renderAt(`/trip/${TOKEN}`);
    expect(await screen.findByText("This trip isn't shared")).toBeInTheDocument();
  });

  it("doesn't query for a malformed token", async () => {
    renderAt("/trip/nope");
    expect(await screen.findByText("This trip isn't shared")).toBeInTheDocument();
    expect(rpc).not.toHaveBeenCalled();
  });
});
