import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within } from "@testing-library/react";

vi.mock("@/lib/supabase", () => ({ supabase: {}, functionHeaders: async () => ({ Authorization: "Bearer x" }) }));

import { CrewFeedbackSheet } from "./CrewFeedback";

type Call = { body: Record<string, unknown> };
let calls: Call[] = [];
let respond: (call: Call) => { status: number; body: unknown };

beforeEach(() => {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    const call = { body: JSON.parse(String(init?.body ?? "{}")) };
    calls.push(call);
    const { status, body } = respond(call);
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const NAMES = ["Sam", "Priya", "Leo", "Ana", "Kofi", "Mei", "Tom", "Zara"];
const person = (name: string, i: number, withTake: boolean) => ({
  name, joinedAt: "", lastSeenAt: "", openedThisTheme: i < 7,
  overall: withTake ? { sentiment: (["love", "mostly_good", "needs_changes"] as const)[i % 3], note: i === 0 ? "Less walking" : null, at: "" } : null,
  vibes: i === 0 ? { food: "more" } : {},
  stops: i === 0 ? [{ stopId: "s1", name: "Sintra hike", dayNumber: 2, reaction: "not_for_me", reasons: ["timing"], note: "Too early" }] : [],
});
const data = (n: number, takes: number) => ({
  version: { number: 1, isCurrent: true, publishedAt: null },
  versions: [{ number: 1, publishedAt: null }],
  linkToken: "t",
  counts: { opened: n + 1, joined: n, weighedIn: takes },
  people: NAMES.slice(0, n).map((name, i) => person(name, i, i < takes)),
  tallies: {
    sentiments: { love: 0, mostly_good: 0, needs_changes: 0 },
    vibes: n ? [{ key: "food", more: 1, just_right: 0, less: 0 }] : [],
    stops: n ? [{ stopId: "s1", name: "Sintra hike", dayNumber: 2, periodLabel: "Morning", love: [], fine: [], notForMe: ["Sam"], reasons: { timing: 1 } }] : [],
  },
  summary: null,
  hasFeedback: takes > 0,
});
const SUMMARY = {
  verdict: "Mostly a yes. Rethink the Sintra hike.",
  keep: [{ what: "Belém Tower", why: "Everyone's favorite", who: ["Sam", "Priya"] }],
  change: [{ what: "Fado night", why: "Too late after the hike", who: ["Ana"] }],
  decide: [{ what: "Sintra hike", options: [{ choice: "Keep it", who: ["Leo"] }, { choice: "Drop it", who: ["Sam"] }] }],
};

const open = () => render(<CrewFeedbackSheet open onOpenChange={() => {}} tripId="trip-1" variantId="slow" themeLabel="🌿 Slow Lisbon" />);

describe("crew's take (organizer)", () => {
  it("0 people: counts and an empty state, no summary call", async () => {
    respond = () => ({ status: 200, body: data(0, 0) });
    open();
    expect(await screen.findByText(/No one has weighed in yet/)).toBeInTheDocument();
    expect(calls.map(c => c.body.action)).toEqual(["get"]);
    expect(screen.queryByText("Everyone")).not.toBeInTheDocument();
  });

  it("1 person: their take, note, vibe and stop reaction under their name", async () => {
    respond = c => ({ status: 200, body: c.body.action === "get" ? data(1, 1) : { summary: { ...SUMMARY, verdict: "Sam mostly likes it" } } });
    open();
    expect(await screen.findByText("Sam mostly likes it")).toBeInTheDocument();
    const sam = screen.getByText("Sam", { selector: "p" }).closest("li")!;
    expect(within(sam).getByText("Weighed in")).toBeInTheDocument();
    expect(within(sam).getByText('"Less walking"')).toBeInTheDocument();
    expect(within(sam).getByText(/Food & drink: More special/)).toBeInTheDocument();
    expect(within(sam).getByText("Sintra hike")).toBeInTheDocument();
    expect(within(sam).getByText('"Too early"')).toBeInTheDocument();
    expect(calls.map(c => c.body.action)).toEqual(["get", "summary"]);
    expect(calls[1].body).toEqual({ action: "summary", tripId: "trip-1", variantId: "slow" });
  });

  it("8 people: everyone listed by status, summary sections shown", async () => {
    respond = c => ({ status: 200, body: c.body.action === "get" ? data(8, 6) : { summary: SUMMARY } });
    open();
    expect(await screen.findByText(SUMMARY.verdict)).toBeInTheDocument();
    expect(screen.getByText("Keep")).toBeInTheDocument();
    expect(screen.getByText("Change")).toBeInTheDocument();
    expect(screen.getByText("Your call")).toBeInTheDocument();
    expect(screen.getByText("Too late after the hike")).toBeInTheDocument();
    const everyone = screen.getByText("Everyone").closest("section")!;
    expect(within(everyone).getAllByRole("listitem").filter(li => li.parentElement?.parentElement === everyone)).toHaveLength(8);
    expect(within(everyone).getAllByText("Weighed in")).toHaveLength(6);
    expect(within(everyone).getByText("Opened, no take yet")).toBeInTheDocument();
    expect(within(everyone).getByText("Hasn't opened this theme")).toBeInTheDocument();
    expect(screen.getByText("Opened the link").previousSibling).toHaveTextContent("9");
  });

  it("a cached summary shows at once", async () => {
    respond = c => (c.body.action === "get"
      ? { status: 200, body: { ...data(1, 1), summary: SUMMARY } }
      : { status: 502, body: { error: "summary_failed" } });
    open();
    expect(await screen.findByText(SUMMARY.verdict)).toBeInTheDocument();
  });

  it("a summary that fails offers a retry", async () => {
    respond = c => (c.body.action === "get" ? { status: 200, body: data(1, 1) } : { status: 502, body: { error: "summary_failed" } });
    open();
    expect(await screen.findByText("The summary didn't come through.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Retry/ })).toBeInTheDocument();
  });
});
