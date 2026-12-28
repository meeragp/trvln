import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { useState, type ComponentProps } from "react";
import { StructuredItinerary } from "./StructuredItinerary";
import { swapStop } from "@/lib/planSync";
import { makeItinerary } from "@/test/fixtures/itinerary";

vi.mock("./DayMap", () => ({ default: () => null }));
vi.mock("@/lib/supabase", () => ({
  functionHeaders: async () => ({ "Content-Type": "application/json" }),
}));

// The page around it, which holds the trip.
function Trip({ data, ...props }: ComponentProps<typeof StructuredItinerary>) {
  const [trip, setTrip] = useState(data);
  return <StructuredItinerary {...props} data={trip} onSwapStop={(spot, to) => setTrip(t => swapStop(t, spot, to, 2))} />;
}

const openDays = () => fireEvent.click(screen.getByRole("button", { name: /^Days \(/ }));
const cardOf = (name: string) => screen.getByText(name).closest(".group") as HTMLElement;

afterEach(() => vi.unstubAllGlobals());

describe("swapping a restaurant from feedback", () => {
  it("sends the request and current price, then shows the new place's price and link", async () => {
    const newUrl = "https://www.google.com/maps/search/?api=1&query=Sunset%20Grill%20Moab";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      changed: true,
      updatedContent: JSON.stringify({ name: "Sunset Grill", description: "White-tablecloth steaks above town." }),
      replacement: {
        name: "Sunset Grill",
        description: "White-tablecloth steaks above town.",
        price: "$60–$90/person",
        url: newUrl,
      },
    })));
    vi.stubGlobal("fetch", fetchMock);

    render(<Trip data={makeItinerary()} />);
    openDays();

    // The comment box, without a vote: "Request a change".
    const card = cardOf("Moab Diner");
    fireEvent.click(within(card).getByTitle("Request a change"));
    fireEvent.change(within(card).getByRole("textbox"), { target: { value: "somewhere fancier" } });
    fireEvent.click(within(card).getByRole("button", { name: /Submit/ }));

    await screen.findByText("Sunset Grill");

    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.itemType).toBe("structured-dining");
    // No fixed dates: the dates the plan was written for.
    expect(body.itemDate).toBe(`trip dates ${makeItinerary().summary.recommendedDates}`);
    expect(body.itemPrice).toBe("$10–$15/person");
    expect(body.feedback).toEqual({ vote: null, comment: "somewhere fancier" });

    const swapped = cardOf("Sunset Grill");
    await waitFor(() => expect(within(swapped).getByText("$60–$90/person")).toBeInTheDocument());
    expect(within(swapped).queryByText("$10–$15/person")).not.toBeInTheDocument();
    const link = within(swapped).getAllByRole("link").map(a => a.getAttribute("href"));
    expect(link).toEqual([newUrl]);
    expect(screen.queryByText("Moab Diner")).not.toBeInTheDocument();
  });

  it("asks again with the date, every place turned down and what was asked before", async () => {
    const names = ["Sunset Grill", "Desert Bistro"];
    const fetchMock = vi.fn(async () => {
      const name = names.shift()!;
      return new Response(JSON.stringify({
        changed: true,
        replacement: { name, description: "Dinner above town.", url: "https://www.google.com/maps/search/?api=1&query=x" },
      }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const sent = (n: number) => JSON.parse((fetchMock.mock.calls[n] as unknown as [string, RequestInit])[1].body as string);
    const ask = (name: string, text: string) => {
      const card = cardOf(name);
      fireEvent.click(within(card).getByTitle("Request a change"));
      const box = within(card).getByRole("textbox");
      // The last note was about the place that left.
      expect(box).toHaveValue("");
      fireEvent.change(box, { target: { value: text } });
      fireEvent.click(within(card).getByRole("button", { name: /Submit/ }));
    };

    const data = makeItinerary();
    const end = new Date(2026, 11, 31 + data.days.length - 1);
    const iso = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`;
    render(<Trip data={data} tripPreferences={{ dateFlexibility: "strict", startDate: "2026-12-31", endDate: iso }} />);
    openDays();

    ask("Moab Diner", "fun, lively but also romantic");
    await screen.findByText("Sunset Grill");
    expect(sent(0).itemDate).toBe("Thursday, December 31, 2026");
    expect(sent(0).rejectedNames).toEqual(["Moab Diner"]);
    expect(sent(0).earlierRequests).toEqual([]);

    ask("Sunset Grill", "fancier");
    await screen.findByText("Desert Bistro");
    expect(sent(1).rejectedNames).toEqual(["Moab Diner", "Sunset Grill"]);
    expect(sent(1).earlierRequests).toEqual(["fun, lively but also romantic"]);
    // The plan it is fitted into is the one on screen, not the original.
    expect(sent(1).fullItinerary).toContain("Sunset Grill");
    expect(sent(1).fullItinerary).not.toContain("Moab Diner");
  });

  it("shows the new stop in the trip summary and highlights too", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      changed: true, replacement: { name: "Fiery Furnace walk", description: "Ranger-led.", price: "$16/person" },
    }))));
    const data = makeItinerary();
    data.summary.highlights[0] = "Sunset at Delicate Arch viewpoint";
    render(<Trip data={data} />);
    openDays();
    const card = cardOf("Sunset at Delicate Arch viewpoint");
    fireEvent.click(within(card).getByTitle("Request a change"));
    fireEvent.click(within(card).getByRole("button", { name: /Submit/ }));
    await screen.findByText("Fiery Furnace walk");

    fireEvent.click(screen.getByRole("button", { name: "Overview" }));
    // Once as a highlight, once on its day in the trip summary.
    expect(screen.getAllByText(/Fiery Furnace walk/)).toHaveLength(2);
    expect(screen.queryByText(/Sunset at Delicate Arch viewpoint/)).not.toBeInTheDocument();
  });

  it("offers no changes where the trip can't take them", () => {
    render(<StructuredItinerary data={makeItinerary()} />);
    openDays();
    expect(screen.queryByTitle("Request a change")).not.toBeInTheDocument();
  });

  // Answers only by being aborted, like a real fetch cut short.
  const hangingFetch = () => vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
    init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
  }));
  const startSwap = () => {
    render(<Trip data={makeItinerary()} />);
    openDays();
    const card = cardOf("Moab Diner");
    fireEvent.click(within(card).getByTitle("Request a change"));
    fireEvent.change(within(card).getByRole("textbox"), { target: { value: "somewhere fancier" } });
    fireEvent.click(within(card).getByRole("button", { name: /Submit/ }));
    return card;
  };

  it("can be cancelled, keeping the stop and the request", async () => {
    const fetchMock = hangingFetch();
    vi.stubGlobal("fetch", fetchMock);
    const card = startSwap();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    fireEvent.click(within(card).getByRole("button", { name: "Cancel" }));
    await within(card).findByRole("button", { name: /Submit/ });
    expect(fetchMock.mock.calls[0][1].signal!.aborted).toBe(true);
    expect(within(card).getByText("Moab Diner")).toBeInTheDocument();
    expect(within(card).getByRole("textbox")).toHaveValue("somewhere fancier");

    // With nothing running, Cancel closes the box.
    fireEvent.click(within(card).getByRole("button", { name: "Cancel" }));
    expect(within(card).queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("can still be cancelled after the box is closed", async () => {
    const fetchMock = hangingFetch();
    vi.stubGlobal("fetch", fetchMock);
    const card = startSwap();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    fireEvent.click(within(card).getByText("What would you change?").parentElement!.querySelector("button")!);
    expect(within(card).queryByRole("textbox")).not.toBeInTheDocument();

    fireEvent.click(within(card).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(within(card).queryByText(/Finding a match/)).not.toBeInTheDocument());
    expect(fetchMock.mock.calls[0][1].signal!.aborted).toBe(true);
    expect(within(card).getByText("Moab Diner")).toBeInTheDocument();
  });
});
