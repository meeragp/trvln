import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("@/lib/supabase", () => ({ supabase: {}, functionHeaders: async () => ({ Authorization: "Bearer x" }) }));

import { CrewFeedbackDialog } from "./CrewFeedback";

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
  proposal: null as unknown,
});
const SUMMARY = {
  verdict: "Mostly a yes. Rethink the Sintra hike.",
  keep: [{ what: "Belém Tower", why: "Everyone's favorite", who: ["Sam", "Priya"] }],
  change: [{ what: "Fado night", why: "Too late after the hike", who: ["Ana"] }],
  decide: [{ what: "Sintra hike", options: [{ choice: "Keep it", who: ["Leo"] }, { choice: "Drop it", who: ["Sam"] }] }],
};

const open = () => render(<CrewFeedbackDialog open onOpenChange={() => {}} tripId="trip-1" variantId="slow" themeLabel="🌿 Slow Lisbon" />);
const showAll = async () => fireEvent.click(await screen.findByRole("tab", { name: /All feedback/ }));

describe("crew's take (organizer)", () => {
  it("0 people: counts and an empty state, no summary call", async () => {
    respond = () => ({ status: 200, body: data(0, 0) });
    open();
    expect(await screen.findByText(/No one has weighed in yet/)).toBeInTheDocument();
    expect(calls.map(c => c.body.action)).toEqual(["get"]);
    expect(screen.queryByText("Everyone")).not.toBeInTheDocument();
    // Nothing to break down yet: no tabs.
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(screen.getByTestId("participation")).toHaveTextContent("No one has joined yet · 1 opened the link");
  });

  it("1 person: their take, note, vibe and stop reaction under their name", async () => {
    respond = c => ({ status: 200, body: c.body.action === "get" ? data(1, 1) : { summary: { ...SUMMARY, verdict: "Sam mostly likes it" } } });
    open();
    expect(await screen.findByText("Sam mostly likes it")).toBeInTheDocument();
    // The full breakdown waits on its own tab.
    expect(screen.queryByText("Everyone")).not.toBeInTheDocument();
    await showAll();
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
    expect(screen.getByTestId("participation")).toHaveTextContent("6 of 8 weighed in · 9 opened the link");
    // The crew at a glance beside the gist; their full feedback on the next tab.
    expect(within(screen.getByRole("region", { name: "The crew" })).getAllByRole("listitem")).toHaveLength(8);
    fireEvent.click(screen.getByRole("button", { name: /See everyone's feedback/ }));
    const everyone = screen.getByText("Everyone").closest("section")!;
    expect(within(everyone).getAllByRole("listitem").filter(li => li.parentElement?.parentElement === everyone)).toHaveLength(8);
    expect(within(everyone).getAllByText("Weighed in")).toHaveLength(6);
    expect(within(everyone).getByText("Opened, no take yet")).toBeInTheDocument();
    expect(within(everyone).getByText("Hasn't opened this theme")).toBeInTheDocument();
  });

  it("ideas: grouped by place with who sent each, a link to the source, and the stop it would replace", async () => {
    const idea = (id: string, by: string, extra: Record<string, unknown>) => ({
      id, by, url: null, note: null, status: "ready", summary: null, thumbnailUrl: null, place: null, stop: null, at: "", ...extra,
    });
    const ideas = [
      idea("i1", "Sam", {
        source: "tiktok", sourceText: "a TikTok", url: "https://vm.tiktok.com/x/", label: "Pastéis de Belém", note: "so good",
        summary: "custard tarts by the river", place: { name: "Pastéis de Belém", kind: "restaurant", lat: 1, lng: 2 },
        stop: { id: "s9", name: "Time Out Market", dayNumber: 1 },
      }),
      idea("i2", "Priya", {
        source: "place", sourceText: "typed in", label: "Pastéis de Belém",
        place: { name: "Pastéis de Belém", kind: null, lat: 1, lng: 2 }, stop: { id: "s9", name: "Time Out Market", dayNumber: 1 },
      }),
      idea("i3", "Leo", { source: "link", sourceText: "a web page", url: "javascript:alert(1)", label: "Rooftop bars", status: "error" }),
    ];
    respond = c => ({ status: 200, body: c.body.action === "get" ? { ...data(3, 1), ideas } : { summary: SUMMARY } });
    open();
    await showAll();
    const section = (await screen.findByText("Ideas from the group")).closest("section")!;
    const groups = within(section).getAllByRole("listitem").filter(li => li.parentElement?.parentElement === section);
    expect(groups).toHaveLength(2);
    expect(within(groups[0]).getByText("Pastéis de Belém")).toBeInTheDocument();
    expect(within(groups[0]).getByText("Instead of Time Out Market · Day 1 · custard tarts by the river")).toBeInTheDocument();
    expect(within(groups[0]).getByText("Sam")).toBeInTheDocument();
    expect(within(groups[0]).getByText("Priya")).toBeInTheDocument();
    expect(within(groups[0]).getByRole("link", { name: "TikTok" })).toHaveAttribute("href", "https://vm.tiktok.com/x/");
    expect(within(groups[0]).getByText('"so good"')).toBeInTheDocument();
    // A link that isn't http(s) is never made clickable.
    expect(within(groups[1]).queryByRole("link")).not.toBeInTheDocument();
    expect(within(groups[1]).getByText("(couldn't read it)")).toBeInTheDocument();
  });

  it("a whole-trip link: the crew's pick across options, most picked first, this one marked", async () => {
    const picks = [{ variantId: "fast", names: ["Leo"] }, { variantId: "slow", names: ["Sam", "Priya"] }];
    respond = c => ({ status: 200, body: c.body.action === "get" ? { ...data(3, 3), picks } : { summary: SUMMARY } });
    render(
      <CrewFeedbackDialog
        open onOpenChange={() => {}} tripId="trip-1" variantId="slow" themeLabel="🌿 Slow Lisbon"
        themeLabels={{ slow: "🌿 Slow Lisbon", fast: "⚡ Fast Lisbon" }}
      />,
    );
    const section = await screen.findByRole("region", { name: "The crew's pick" });
    const rows = within(section).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("🌿 Slow Lisbon2 of 3This option · Sam, Priya");
    expect(rows[1]).toHaveTextContent("⚡ Fast Lisbon1 of 3Leo");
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

  const CHANGES = [
    {
      id: "c1", type: "swap", stopId: "s1", stopName: "Sintra hike", newStop: { id: "sn", kind: "activity", name: "Gulbenkian", description: "Art and gardens." },
      to: { day: 2, period: "Morning" }, summary: "Swap Sintra hike for Gulbenkian", reason: "2 of 3 said it starts too early.",
      refs: [{ key: "stop:s1:not_for_me", count: 2, label: "Sintra hike (day 2, morning): not for me", names: ["Sam", "Ana"] }],
      bookAhead: { add: [], remove: ["Sintra guide"] }, flags: [{ kind: "hours", text: "Closed on Monday mornings, per Google." }], decision: null,
    },
    {
      id: "c2", type: "cut", stopId: "s2", stopName: "Fado night", newStop: null, to: null, summary: "Cut Fado night",
      reason: "1 of 3 wants earlier nights.", refs: [{ key: "vibe:nightlife:less", count: 1, label: "Vibe check, Nightlife: less", names: ["Leo"] }],
      bookAhead: { add: [], remove: [] }, flags: [], decision: null,
    },
  ];
  const V2 = {
    ...data(3, 0),
    version: { number: 2, isCurrent: true, publishedAt: "", changelog: [{ changeType: "swap", summary: "Swap Sintra hike for Gulbenkian", reason: "Based on feedback from 2 people." }] },
    versions: [{ number: 1, publishedAt: "" }, { number: 2, publishedAt: "" }],
  };
  const proposalWith = (decisions: (string | null)[]) => ({
    id: "p1", status: "pending", createdAt: "", changes: CHANGES.map((c, i) => ({ ...c, decision: decisions[i] })),
  });

  it("revise with feedback: suggested changes, accept one, publish the next version", async () => {
    let version = 1;
    respond = c => {
      switch (c.body.action) {
        case "get": return { status: 200, body: version === 1 ? data(3, 3) : V2 };
        case "summary": return { status: 200, body: { summary: SUMMARY } };
        case "revise": return { status: 200, body: { proposal: proposalWith([null, null]) } };
        case "decide": return { status: 200, body: { proposal: proposalWith([c.body.decision as string, null]) } };
        case "publish":
          version = 2;
          return { status: 200, body: { versionNumber: 2, itinerary: { days: [] }, changelog: [{ change_type: "swap", summary: "Swap", reason: "r" }], bookAhead: { added: [], removed: ["Sintra guide"] }, skipped: [] } };
        default: return { status: 400, body: {} };
      }
    };
    const onPublished = vi.fn();
    const onOpenChange = vi.fn();
    render(<CrewFeedbackDialog open onOpenChange={onOpenChange} tripId="trip-1" variantId="slow" themeLabel="Slow" onPublished={onPublished} />);
    fireEvent.click(await screen.findByRole("button", { name: "Revise with feedback" }));
    expect(await screen.findByText("Swap Sintra hike for Gulbenkian")).toBeInTheDocument();
    expect(screen.getByText("Closed on Monday mornings, per Google.")).toBeInTheDocument();
    expect(screen.getByText(/drops Sintra guide/)).toBeInTheDocument();
    // Names behind each change: the organizer's view only.
    expect(screen.getByText("From Sam, Ana")).toBeInTheDocument();
    const publish = screen.getByRole("button", { name: "Accept a change to publish" });
    expect(publish).toBeDisabled();

    const first = screen.getByRole("group", { name: "Decide: Swap Sintra hike for Gulbenkian" });
    fireEvent.click(within(first).getByRole("button", { name: /Accept/ }));
    await waitFor(() => expect(calls.some(c => c.body.action === "decide" && c.body.changeId === "c1" && c.body.decision === "accepted")).toBe(true));
    fireEvent.click(await screen.findByRole("button", { name: "Publish version 2 with 1 change" }));

    // A clear confirmation: it's live, what went out, and a way back to the plan.
    expect(await screen.findByText("Version 2 is live")).toBeInTheDocument();
    expect(onPublished).toHaveBeenCalledWith(expect.objectContaining({ versionNumber: 2 }));
    expect(screen.getByText(/Sintra guide, no longer needed/)).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "v2 · live" })).toBeInTheDocument();
    // Still up once v2 has loaded.
    expect(screen.getByText("Version 2 is live")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "See the new plan" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("the live version says what changed while the crew's take on it comes in; an old version is marked as history", async () => {
    respond = c => ({ status: 200, body: c.body.action === "summary" ? { summary: SUMMARY } : c.body.version === 1 ? { ...data(3, 3), version: { number: 1, isCurrent: false, publishedAt: "" }, versions: V2.versions } : V2 });
    open();
    const changed = await screen.findByRole("region", { name: "What changed in version 2" });
    expect(within(changed).getByText("Swap Sintra hike for Gulbenkian")).toBeInTheDocument();
    expect(screen.getByText("Waiting on the crew")).toBeInTheDocument();
    expect(screen.getByText(/Feedback on version 2 starts fresh/)).toBeInTheDocument();
    expect(screen.getByTestId("participation")).toHaveTextContent("0 of 3 weighed in on v2");

    fireEvent.click(screen.getByRole("button", { name: "v1" }));
    expect(await screen.findByText(/Version 2 is live, so this one is history/)).toBeInTheDocument();
    expect(await screen.findByText(SUMMARY.verdict)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Revise with feedback" })).not.toBeInTheDocument();
  });

  it("a pending proposal comes back when the panel reopens, and accept all accepts every change", async () => {
    respond = c => (c.body.action === "get"
      ? { status: 200, body: { ...data(3, 3), proposal: proposalWith([null, "rejected"]) } }
      : c.body.action === "decide" ? { status: 200, body: { proposal: proposalWith(["accepted", "accepted"]) } }
      : { status: 200, body: { summary: SUMMARY } });
    open();
    expect(await screen.findByText("2 suggested changes")).toBeInTheDocument();
    expect(screen.getByText("0 of 2 accepted")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Accept all" }));
    expect(await screen.findByRole("button", { name: "Publish version 2 with 2 changes" })).toBeEnabled();
    expect(calls.find(c => c.body.action === "decide")!.body).toMatchObject({ all: true, decision: "accepted", proposalId: "p1" });
  });

  it("nothing to change says so", async () => {
    respond = c => (c.body.action === "get" ? { status: 200, body: data(1, 1) }
      : c.body.action === "revise" ? { status: 200, body: { proposal: null, reason: "no_changes" } }
      : { status: 200, body: { summary: SUMMARY } });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Revise with feedback" }));
    expect(await screen.findByText(/Nothing in the feedback calls for a change/)).toBeInTheDocument();
  });
});
