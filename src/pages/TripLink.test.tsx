import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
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
const noFeedback = () => ({ mine: { overall: null, vibes: {}, stops: {} }, status: { weighedIn: 0, joined: 1, names: [] } });
const withIds = () => {
  const it = makeItinerary();
  it.days.forEach((d, di) => d.periods.forEach((p, pi) => {
    p.activities.forEach((a, ai) => { a.id = `s${di}${pi}${ai}aaaaaaa`; });
    p.dining?.forEach((x, xi) => { x.id = `s${di}${pi}${xi}ddddddd`; });
  }));
  return it;
};
const view = (me: { name: string }, extra: Record<string, unknown> = {}) => ({
  trip: { ...header, preferences: {} },
  version: { number: 1, isCurrent: true, publishedAt: "2026-12-01T00:00:00Z", itinerary: withIds(), changelog: [] },
  versions: [{ number: 1, publishedAt: "2026-12-01T00:00:00Z" }],
  me,
  feedback: { open: true, vibeSections: [{ key: "food", examples: ["Moab Diner"] }, { key: "outdoors", examples: [] }], ...noFeedback() },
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

    expect(await screen.findByText(/Hi Sam/)).toBeInTheDocument();
    expect(screen.queryByLabelText("What's your first name?")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Days \(/ }));
    expect(screen.getAllByText(DAY_ONE).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Request changes")).not.toBeInTheDocument();
    // The join brings the plan back with it: no second view call.
    expect(calls.map(c => c.body.action)).toEqual(["view", "join"]);
    const join = calls.find(c => c.body.action === "join")!;
    expect(join.body).toEqual({ action: "join", token: TOKEN, name: "Sam" });
    expect(join.headers["x-device-token"]).toBe(calls[0].headers["x-device-token"]);
  });

  it("skips the name step for a returning visitor", async () => {
    respond = () => ({ status: 200, body: view({ name: "Sam" }) });
    renderAt(`/t/${TOKEN}`);
    expect(await screen.findByText(/Hi Sam/)).toBeInTheDocument();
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

  it("shows friends what a new version changed and why", async () => {
    const changelog = [
      { changeType: "swap", summary: "Swap Sintra hike for Gulbenkian", reason: "2 of 5 said it starts too early." },
      { changeType: "edit", summary: "Other updates from Maya", reason: "" },
    ];
    respond = () => ({ status: 200, body: view({ name: "Sam" }, { version: { number: 2, isCurrent: true, publishedAt: null, itinerary: makeItinerary(), changelog }, versions: [{ number: 1, publishedAt: null }, { number: 2, publishedAt: null }] }) });
    renderAt(`/t/${TOKEN}`);
    const card = await screen.findByRole("region", { name: "What changed" });
    expect(within(card).getByText("New in version 2")).toBeInTheDocument();
    expect(within(card).getByText("Swap Sintra hike for Gulbenkian")).toBeInTheDocument();
    expect(within(card).getByText("2 of 5 said it starts too early.")).toBeInTheDocument();
    expect(within(card).getByText("Other updates from Maya")).toBeInTheDocument();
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

  it("takes an overall take in two taps, then a skippable vibe check, then shows a summary", async () => {
    let state = noFeedback();
    respond = call => {
      if (call.body.action === "overall") {
        state = { mine: { ...state.mine, overall: { sentiment: call.body.sentiment as string, note: call.body.note as string | null } as never }, status: { weighedIn: 1, joined: 1, names: ["Sam"] } as never };
        return { status: 200, body: state };
      }
      if (call.body.action === "vibes") {
        state = { ...state, mine: { ...state.mine, vibes: call.body.vibes as never } };
        return { status: 200, body: state };
      }
      return { status: 200, body: view({ name: "Sam" }) };
    };
    renderAt(`/t/${TOKEN}`);
    expect(await screen.findByText("Nobody has weighed in yet. Be the first!")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /Mostly good/ }));
    fireEvent.change(screen.getByLabelText(/What would you tweak/), { target: { value: "One less hike" } });
    fireEvent.click(screen.getByRole("button", { name: "Send my take" }));

    expect(await screen.findByText("Dial the vibe")).toBeInTheDocument();
    expect(calls.find(c => c.body.action === "overall")!.body).toEqual({ action: "overall", token: TOKEN, sentiment: "mostly_good", note: "One less hike" });
    expect(screen.getByText("1 of 1 has weighed in")).toBeInTheDocument();

    fireEvent.click(within(screen.getByRole("radiogroup", { name: /Food & drink/ })).getByRole("radio", { name: "More special" }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByText("Thanks, Sam!")).toBeInTheDocument();
    expect(calls.find(c => c.body.action === "vibes")!.body).toEqual({ action: "vibes", token: TOKEN, vibes: { food: "more" } });
    expect(screen.getByRole("button", { name: "Change your vibe check" })).toHaveTextContent("More special meals");

    // Changing the take goes back to step 1 with the answer filled in.
    fireEvent.click(screen.getByRole("button", { name: "Change your take" }));
    expect(screen.getByRole("radio", { name: /Mostly good/ })).toHaveAttribute("aria-checked", "true");
  });

  it("skipping the vibe check still lands on the summary", async () => {
    respond = call => call.body.action === "overall"
      ? { status: 200, body: { mine: { overall: { sentiment: "love", note: null }, vibes: {}, stops: {} }, status: { weighedIn: 1, joined: 3, names: ["Sam"] } } }
      : { status: 200, body: view({ name: "Sam" }) };
    renderAt(`/t/${TOKEN}`);
    fireEvent.click(await screen.findByRole("radio", { name: /Love it/ }));
    fireEvent.click(screen.getByRole("button", { name: "Send my take" }));
    fireEvent.click(await screen.findByRole("button", { name: "Skip" }));
    expect(await screen.findByText("Thanks, Sam!")).toBeInTheDocument();
    expect(screen.getByText("1 of 3 have weighed in")).toBeInTheDocument();
    expect(calls.some(c => c.body.action === "vibes")).toBe(false);
  });

  it("reacts to a stop; 'not for me' opens reasons and a note", async () => {
    let stops: Record<string, unknown> = {};
    respond = call => {
      if (call.body.action === "react") {
        stops = call.body.reaction === null ? {} : { [call.body.stopId as string]: { reaction: call.body.reaction, reasons: call.body.reasons ?? [], note: call.body.note ?? null } };
        return { status: 200, body: { mine: { overall: null, vibes: {}, stops }, status: noFeedback().status } };
      }
      return { status: 200, body: view({ name: "Sam" }) };
    };
    renderAt(`/t/${TOKEN}`);
    fireEvent.click(await screen.findByRole("button", { name: /^Days \(/ }));
    const bar = screen.getAllByRole("group", { name: /^Your reaction to / })[0];
    fireEvent.click(within(bar).getByRole("button", { name: /Not for me/ }));
    await screen.findByText("What's the catch?");
    const react = calls.filter(c => c.body.action === "react");
    expect(react[0].body).toMatchObject({ reaction: "not_for_me", stopId: expect.stringMatching(/^s0/) });

    fireEvent.click(screen.getByRole("button", { name: "Too pricey" }));
    fireEvent.change(screen.getByLabelText(/^Note about/), { target: { value: "Pricey" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByText("What's the catch?")).not.toBeInTheDocument());
    expect(calls.filter(c => c.body.action === "react")[1].body).toMatchObject({ reaction: "not_for_me", reasons: ["too_pricey"], note: "Pricey" });

    // Tapping the chosen reaction again takes it back.
    fireEvent.click(within(bar).getByRole("button", { name: /Not for me/ }));
    await waitFor(() => expect(calls.filter(c => c.body.action === "react")[2].body).toMatchObject({ reaction: null }));
  });

  it("an earlier version shows no feedback controls", async () => {
    respond = () => ({ status: 200, body: view({ name: "Sam" }, { feedback: { open: false, vibeSections: [], ...noFeedback() } }) });
    renderAt(`/t/${TOKEN}`);
    expect(await screen.findByText(/This is an earlier version/)).toBeInTheDocument();
    expect(screen.queryByText("How's the plan looking?")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Days \(/ }));
    expect(screen.queryByRole("group", { name: /^Your reaction to / })).not.toBeInTheDocument();
  });

  it("adds an idea from whatever was pasted, shows it being read, then what it found, and can take it back", async () => {
    const pending = { id: "11111111-1111-4111-8111-111111111111", stopId: null, stopName: null, kind: "tiktok", url: "https://vm.tiktok.com/x/", note: "so good", status: "pending", label: "A TikTok", place: null, summary: null, thumbnailUrl: null };
    const ready = { ...pending, status: "ready", label: "Pastéis de Belém", place: { name: "Pastéis de Belém" }, summary: "custard tarts by the river" };
    let ideas: unknown[] = [];
    respond = call => {
      if (call.body.action === "idea") return { status: 200, body: { ideas: (ideas = [pending]) } };
      if (call.body.action === "ideas") return { status: 200, body: { ideas: (ideas = [ready]) } };
      if (call.body.action === "idea_remove") return { status: 200, body: { ideas: (ideas = []) } };
      return { status: 200, body: view({ name: "Sam" }) };
    };
    renderAt(`/t/${TOKEN}`);
    const card = await screen.findByRole("region", { name: "Your ideas" });
    expect(within(card).getByText("Got a spot in mind?")).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("button", { name: /Add/ }));
    fireEvent.change(within(card).getByLabelText("Your idea"), { target: { value: "so good https://vm.tiktok.com/x/" } });
    fireEvent.click(within(card).getByRole("button", { name: "Add" }));

    expect(await within(card).findByText("Watching the video…")).toBeInTheDocument();
    expect(calls.find(c => c.body.action === "idea")!.body).toEqual({ action: "idea", token: TOKEN, text: "so good https://vm.tiktok.com/x/" });
    // Polls while it's being read, then shows what it found.
    expect(await within(card).findByText("Pastéis de Belém", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(within(card).getByText("custard tarts by the river")).toBeInTheDocument();
    const polls = calls.filter(c => c.body.action === "ideas").length;
    await new Promise(r => setTimeout(r, 3500));
    expect(calls.filter(c => c.body.action === "ideas").length).toBe(polls);

    fireEvent.click(within(card).getByRole("button", { name: "Remove Pastéis de Belém" }));
    await waitFor(() => expect(within(card).queryByText("Pastéis de Belém")).not.toBeInTheDocument());
    expect(calls.find(c => c.body.action === "idea_remove")!.body).toEqual({ action: "idea_remove", token: TOKEN, ideaId: pending.id });
    expect(ideas).toEqual([]);
  }, 15000);

  it("'not for me' asks for something better, sent as an idea for that stop", async () => {
    respond = call => {
      if (call.body.action === "react") {
        return { status: 200, body: { mine: { overall: null, vibes: {}, stops: { [call.body.stopId as string]: { reaction: "not_for_me", reasons: [], note: null } }, ideas: [] }, status: noFeedback().status } };
      }
      if (call.body.action === "idea") {
        return { status: 200, body: { ideas: [{ id: "i1", stopId: call.body.stopId, stopName: "x", kind: "place", url: null, note: null, status: "ready", label: "LX Factory", place: { name: "LX Factory" }, summary: null, thumbnailUrl: null }] } };
      }
      return { status: 200, body: view({ name: "Sam" }) };
    };
    renderAt(`/t/${TOKEN}`);
    fireEvent.click(await screen.findByRole("button", { name: /^Days \(/ }));
    const bar = screen.getAllByRole("group", { name: /^Your reaction to / })[0];
    fireEvent.click(within(bar).getByRole("button", { name: /Not for me/ }));
    expect(await screen.findByText(/Got something better\?/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Your idea instead"), { target: { value: "LX Factory" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Add" }).at(-1)!);
    await waitFor(() => expect(calls.some(c => c.body.action === "idea")).toBe(true));
    const idea = calls.find(c => c.body.action === "idea")!.body;
    expect(idea).toMatchObject({ text: "LX Factory", stopId: expect.stringMatching(/^s0/) });
    expect(idea.stopId).toBe(calls.find(c => c.body.action === "react")!.body.stopId);
    expect((await screen.findAllByText("LX Factory")).length).toBeGreaterThan(0);
  });
});

describe("whole-trip link page", () => {
  const tripHeader = { ...header, optionCount: 3 };
  const opts = (active: string, myPick: string | null = null) => ({
    active,
    myPick,
    list: [
      { id: "slow", name: "Slow Lisbon", emoji: "🌿", tagline: "Long lunches", versionNumber: 1, itinerary: withIds(), weighedIn: false },
      { id: "night", name: "Lisbon After Dark", emoji: "🌙", tagline: null, versionNumber: 1, itinerary: withIds(), weighedIn: true },
      { id: "sea", name: "Coast & Sintra", emoji: "🌊", tagline: null, versionNumber: 1, itinerary: withIds(), weighedIn: false },
    ],
  });
  const tripView = (active = "slow", myPick: string | null = null) => ({
    ...view({ name: "Sam" }),
    trip: { ...tripHeader, preferences: {} },
    options: opts(active, myPick),
  });

  it("before joining, says how many options there are and how comparing works", async () => {
    respond = () => ({ status: 200, body: { ...gated(), trip: tripHeader } });
    renderAt(`/t/${TOKEN}`);
    expect(await screen.findByText("Mar 3 – 9, 2027 · 3 ways to do it")).toBeInTheDocument();
    expect(screen.getByText("Compare the options")).toBeInTheDocument();
    expect(screen.getByText("Pick your favorite")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /See the options/ })).toBeInTheDocument();
  });

  it("shows every option, which you've weighed in on, and asks about the open one by name", async () => {
    respond = () => ({ status: 200, body: tripView() });
    renderAt(`/t/${TOKEN}`);
    expect(await screen.findByRole("heading", { name: "3 ways to do this trip" })).toBeInTheDocument();
    for (const name of ["Slow Lisbon", "Lisbon After Dark", "Coast & Sintra"]) {
      expect(screen.getAllByText(name).length).toBeGreaterThan(0);
    }
    expect(screen.getByText("✓ Take sent")).toBeInTheDocument();
    expect(screen.getByText("Option 1 of 3")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "How's 🌿 Slow Lisbon looking?" })).toBeInTheDocument();
  });

  it("feedback names the open option", async () => {
    respond = call => call.body.action === "overall"
      ? { status: 200, body: noFeedback() }
      : { status: 200, body: tripView() };
    renderAt(`/t/${TOKEN}`);
    await screen.findByRole("heading", { name: "How's 🌿 Slow Lisbon looking?" });
    fireEvent.click(screen.getAllByRole("radio")[0]);
    fireEvent.click(screen.getByRole("button", { name: "Send my take" }));
    await waitFor(() => expect(calls.some(c => c.body.action === "overall")).toBe(true));
    expect(calls.find(c => c.body.action === "overall")!.body).toMatchObject({ token: TOKEN, variantId: "slow" });
  });

  it("opens another option from its card, or with Next at the end of the plan", async () => {
    respond = call => ({ status: 200, body: tripView((call.body.variantId as string) ?? "slow") });
    renderAt(`/t/${TOKEN}`);
    await screen.findByText("Option 1 of 3");
    fireEvent.click(screen.getByRole("button", { name: /Coast & Sintra/ }));
    expect(await screen.findByText("Option 3 of 3")).toBeInTheDocument();
    expect(calls.at(-1)!.body).toEqual({ action: "view", token: TOKEN, variantId: "sea" });

    fireEvent.click(screen.getByRole("button", { name: /Next: 🌿 Slow Lisbon/ }));
    expect(await screen.findByText("Option 1 of 3")).toBeInTheDocument();
  });

  it("picks the open option, and takes the pick back", async () => {
    respond = call => call.body.action === "pick"
      ? { status: 200, body: { myPick: call.body.variantId } }
      : { status: 200, body: tripView() };
    renderAt(`/t/${TOKEN}`);
    fireEvent.click(await screen.findByRole("button", { name: "I'd pick this one" }));
    expect(await screen.findByRole("button", { name: "Your pick" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/★ Your pick/)).toBeInTheDocument();
    expect(calls.at(-1)!.body).toEqual({ action: "pick", token: TOKEN, variantId: "slow" });

    fireEvent.click(screen.getByRole("button", { name: "Your pick" }));
    expect(await screen.findByRole("button", { name: "I'd pick this one" })).toBeInTheDocument();
    expect(calls.at(-1)!.body).toEqual({ action: "pick", token: TOKEN, variantId: null });
  });

  it("puts a failed pick back", async () => {
    respond = call => call.body.action === "pick" ? { status: 500, body: {} } : { status: 200, body: tripView("slow", "night") };
    renderAt(`/t/${TOKEN}`);
    fireEvent.click(await screen.findByRole("button", { name: "Pick this one instead" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That didn't save");
    expect(screen.getByRole("button", { name: "Pick this one instead" })).toBeInTheDocument();
  });

  it("shows each option's card photo as the organizer sees it", async () => {
    const photo = (id: string) => ({ name: `places/${id}/photos/p`, placeId: id, attributions: [{ displayName: "Ana" }] });
    const base = tripView();
    base.options.list[0] = { ...base.options.list[0], cover: photo("belem") } as typeof base.options.list[0];
    base.options.list[1] = { ...base.options.list[1], cover: photo("bairro") } as typeof base.options.list[1];
    respond = () => ({ status: 200, body: base });
    renderAt(`/t/${TOKEN}`);
    await screen.findByText("Option 1 of 3");
    const srcs = Array.from(document.querySelectorAll("img")).map(i => i.getAttribute("src") ?? "");
    expect(srcs.some(s => s.includes(encodeURIComponent("places/belem/photos/p")))).toBe(true);
    expect(srcs.some(s => s.includes(encodeURIComponent("places/bairro/photos/p")))).toBe(true);
  });

  it("compares the options side by side and opens one from there", async () => {
    respond = call => ({ status: 200, body: tripView((call.body.variantId as string) ?? "slow") });
    renderAt(`/t/${TOKEN}`);
    fireEvent.click(await screen.findByRole("button", { name: "Compare side by side" }));
    const opens = screen.getAllByRole("button", { name: "Open this trip" });
    expect(opens).toHaveLength(3);
    fireEvent.click(opens[1]);
    expect(await screen.findByText("Option 2 of 3")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open this trip" })).not.toBeInTheDocument();
  });
});
