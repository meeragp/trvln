import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

const rows = [
  {
    id: "nz", title: "Queenstown, New Zealand · Jan 2027", created_at: "2026-12-14T10:00:00Z",
    saved: true, share_token: null, share_status: "live", last_reply_at: "2026-12-14T12:00:00Z",
    themes: [{ name: "Glaciers & Northern Lights", emoji: "🌌" }],
    people: [{ name: "Ana", weighedIn: true }, { name: "Ben", weighedIn: false }],
  },
  {
    id: "uyuni", title: "Uyuni, Bolivia · May", created_at: "2026-12-13T10:00:00Z", opened_at: "2026-12-15T09:00:00Z",
    saved: true, share_token: null, share_status: null, last_reply_at: null,
    themes: [{ name: "Uyuni Salt & Stars", emoji: "✨" }], people: [],
    wish: "Stars, salt flats and https://www.instagram.com/reel/abc nothing too rushed",
  },
  {
    id: "oaxaca", title: "Oaxaca, Mexico · Dec 2026 – Jan 2027", created_at: "2026-12-12T10:00:00Z",
    saved: false, share_token: null, share_status: null, last_reply_at: null,
    themes: [{ name: "Jungle Volcano Trek", emoji: "🌋" }], people: [],
  },
];

const update = vi.fn();
const rpc = vi.fn();
const lookUpListCovers = vi.fn();

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: (...args: unknown[]) => rpc(...args),
    from: () => ({
      update: (fields: unknown) => ({ eq: (_col: string, id: string) => { update(id, fields); return Promise.resolve({ error: null }); } }),
    }),
  },
  functionHeaders: async () => ({ Authorization: "Bearer x" }),
}));

// Trips with no photo have one looked up; keep that off the network.
vi.mock("@/lib/listCovers", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/listCovers")>()),
  lookUpListCovers: (...args: unknown[]) => lookUpListCovers(...args),
}));

import { SavedTripsList } from "./SavedTripsList";

const renderList = () =>
  render(<SavedTripsList onBack={() => {}} onHome={() => {}} onOpen={() => {}} />);

describe("Your trips", () => {
  beforeEach(() => {
    update.mockReset();
    rpc.mockReset().mockResolvedValue({ data: rows, error: null });
    lookUpListCovers.mockReset().mockResolvedValue(undefined);
  });

  it("looks up a cover photo for each trip that has none", async () => {
    renderList();
    await screen.findByText("Queenstown, New Zealand");
    await vi.waitFor(() => expect(lookUpListCovers).toHaveBeenCalledTimes(1));
    const [trips, headers] = lookUpListCovers.mock.calls[0];
    expect((trips as { id: string }[]).map(t => t.id)).toEqual(["nz", "uyuni", "oaxaca"]);
    expect(headers).toEqual({ Authorization: "Bearer x" });
  });

  it("opens on Saved, with who a shared trip went to and how many replied", async () => {
    renderList();
    expect(await screen.findByText("Queenstown, New Zealand")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Saved/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Uyuni, Bolivia")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Oaxaca/ })).not.toBeInTheDocument();
    expect(screen.getByText("Shared with Ana and Ben")).toBeInTheDocument();
    expect(screen.getByText(/1 of 2 weighed in/)).toBeInTheDocument();
  });

  it("quotes what the traveler wrote for a trip, without the links", async () => {
    renderList();
    expect(await screen.findByText("“Stars, salt flats and nothing too rushed”")).toBeInTheDocument();
    // A trip with nothing written shows no quote
    expect(screen.getAllByText(/^“/)).toHaveLength(1);
  });

  it("shows only shared trips under Shared, and every trip under History, last opened first", async () => {
    renderList();
    await screen.findByRole("button", { name: "Queenstown, New Zealand" });

    fireEvent.click(screen.getByRole("tab", { name: /Shared/ }));
    expect(screen.getByRole("button", { name: "Queenstown, New Zealand" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Uyuni, Bolivia" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /History/ }));
    const places = screen.getAllByRole("listitem").map(li => within(li).getAllByRole("button")[0].textContent);
    expect(places).toEqual(["Uyuni, Bolivia", "Queenstown, New Zealand", "Oaxaca, Mexico"]);
  });

  it("saves a trip from History, adding it to Saved", async () => {
    renderList();
    await screen.findByRole("button", { name: "Queenstown, New Zealand" });
    fireEvent.click(screen.getByRole("tab", { name: /History/ }));
    const oaxaca = screen.getByRole("button", { name: "Oaxaca, Mexico" }).closest("li")!;
    fireEvent.click(within(oaxaca).getByRole("button", { name: "Save trip" }));

    await vi.waitFor(() => expect(update).toHaveBeenCalledWith("oaxaca", { saved: true }));
    await vi.waitFor(() => expect(screen.getByRole("tab", { name: /Saved/ })).toHaveTextContent("3"));
    expect(within(oaxaca).getByRole("button", { name: "Remove from saved" })).toBeInTheDocument();
  });
});
