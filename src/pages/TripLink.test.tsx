import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { makeItinerary } from "@/test/fixtures/itinerary";

vi.mock("@/lib/supabase", () => ({ supabase: {}, functionHeaders: async () => ({}) }));
vi.mock("@/components/DayMap", () => ({ default: () => null }));

import TripLink from "./TripLink";

const TOKEN = "0123456789abcdef0123456789abcdef";

type Call = { url: string; body: Record<string, unknown>; headers: Record<string, string> };
let calls: Call[] = [];
let respond: (call: Call) => { status: number; body: unknown };

const header = { title: "Lisbon", dates: "Mar 3 – 9, 2027", organizerName: "Maya", hasCover: false };
// Before joining, the server sends only the header.
const gated = () => ({ trip: header, version: null, versions: [], me: null });
const view = (me: { name: string }, extra: Record<string, unknown> = {}) => ({
  trip: { ...header, preferences: {} },
  version: { number: 1, isCurrent: true, publishedAt: "2026-12-01T00:00:00Z", itinerary: makeItinerary(), changelog: [] },
  versions: [{ number: 1, publishedAt: "2026-12-01T00:00:00Z" }],
  me,
  ...extra,
});
const DAY_ONE = "Arrival and Arches at golden hour";

beforeEach(() => {
  calls = [];
  document.cookie = "trvln_device=; Max-Age=0; Path=/";
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const call = { url, body: JSON.parse(String(init?.body ?? "{}")), headers: (init?.headers ?? {}) as Record<string, string> };
    calls.push(call);
    const { status, body } = respond(call);
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const renderAt = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes><Route path="/t/:token" element={<TripLink />} /></Routes>
  </MemoryRouter>,
);

describe("feedback link page", () => {
  it("shows a first-time visitor only the organizer's ask and the trip, and asks for a first name before the plan", async () => {
    respond = () => ({ status: 200, body: gated() });
    renderAt(`/t/${TOKEN}`);
    expect(await screen.findByRole("heading", { name: "Lisbon" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Days \(/ })).not.toBeInTheDocument();
    expect(screen.getByText("Maya wants your take")).toBeInTheDocument();
    expect(screen.getByText("Mar 3 – 9, 2027")).toBeInTheDocument();
    expect(screen.getByLabelText("What's your first name?")).toBeInTheDocument();
    expect(screen.queryByText(DAY_ONE)).not.toBeInTheDocument();

    expect(calls[0].body).toEqual({ action: "view", token: TOKEN });
    expect(calls[0].headers["x-device-token"]).toMatch(/^[0-9a-f]{32}$/);
  });

  it("joins with the typed name on the same device token, then greets by name and shows the plan", async () => {
    respond = call => call.body.action === "join"
      ? { status: 200, body: view({ name: "Sam" }) }
      : { status: 200, body: gated() };
    renderAt(`/t/${TOKEN}`);
    const input = await screen.findByLabelText("What's your first name?");
    fireEvent.change(input, { target: { value: "Sam" } });
    fireEvent.click(screen.getByRole("button", { name: /See the plan/ }));

    expect(await screen.findByText(/Hi Sam\./)).toBeInTheDocument();
    expect(screen.queryByLabelText("What's your first name?")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Days \(/ }));
    expect(screen.getAllByText(DAY_ONE).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Edit the itinerary")).not.toBeInTheDocument();
    // The join brings the plan back with it: no second view call.
    expect(calls.map(c => c.body.action)).toEqual(["view", "join"]);
    const join = calls.find(c => c.body.action === "join")!;
    expect(join.body).toEqual({ action: "join", token: TOKEN, name: "Sam" });
    expect(join.headers["x-device-token"]).toBe(calls[0].headers["x-device-token"]);
  });

  it("skips the name step for a returning visitor", async () => {
    respond = () => ({ status: 200, body: view({ name: "Sam" }) });
    renderAt(`/t/${TOKEN}`);
    expect(await screen.findByText(/Hi Sam\./)).toBeInTheDocument();
    expect(screen.queryByLabelText("What's your first name?")).not.toBeInTheDocument();
  });

  it("keeps the device token across visits", async () => {
    respond = () => ({ status: 200, body: gated() });
    const first = renderAt(`/t/${TOKEN}`);
    await screen.findByRole("heading", { name: "Lisbon" });
    first.unmount();
    renderAt(`/t/${TOKEN}`);
    await screen.findByRole("heading", { name: "Lisbon" });
    expect(calls).toHaveLength(2);
    expect(calls[1].headers["x-device-token"]).toBe(calls[0].headers["x-device-token"]);
  });

  it("says a turned-off link is off", async () => {
    respond = () => ({ status: 404, body: { error: "link_not_found" } });
    renderAt(`/t/${TOKEN}`);
    expect(await screen.findByRole("heading", { name: "This link is turned off" })).toBeInTheDocument();
  });

  it("doesn't call the server for a malformed token", async () => {
    respond = () => ({ status: 200, body: gated() });
    renderAt("/t/nope");
    expect(await screen.findByRole("heading", { name: "This link is turned off" })).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it("lets a visitor look at an earlier version and come back", async () => {
    const v2 = view({ name: "Sam" }, { version: { number: 2, isCurrent: true, publishedAt: null, itinerary: makeItinerary(), changelog: [] }, versions: [{ number: 1, publishedAt: null }, { number: 2, publishedAt: null }] });
    const v1 = view({ name: "Sam" }, { version: { number: 1, isCurrent: false, publishedAt: null, itinerary: makeItinerary(), changelog: [] }, versions: [{ number: 1, publishedAt: null }, { number: 2, publishedAt: null }] });
    respond = call => ({ status: 200, body: call.body.version === 1 ? v1 : v2 });
    renderAt(`/t/${TOKEN}`);
    fireEvent.change(await screen.findByLabelText("See an earlier version"), { target: { value: "1" } });
    expect(await screen.findByText("You're looking at version 1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "See the latest" }));
    await waitFor(() => expect(screen.getByText("Version 2, the latest")).toBeInTheDocument());
  });

  it("tells a friend why a day is locked instead of offering an unlock button", async () => {
    const itinerary = makeItinerary();
    itinerary.days[0] = { ...itinerary.days[0], periods: [], locked: true };
    respond = () => ({ status: 200, body: view({ name: "Sam" }, { version: { number: 1, isCurrent: true, publishedAt: null, itinerary, changelog: [] } }) });
    renderAt(`/t/${TOKEN}`);
    fireEvent.click(await screen.findByRole("button", { name: /^Days \(/ }));
    expect(await screen.findByText("Not planned yet")).toBeInTheDocument();
    expect(screen.getByText(/Maya is planning on a preview/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /unlock/i })).not.toBeInTheDocument();
  });
});
