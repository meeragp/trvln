import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { StructuredItinerary } from "./StructuredItinerary";
import { makeItinerary } from "@/test/fixtures/itinerary";

vi.mock("./DayMap", () => ({ default: () => null }));
vi.mock("@/lib/supabase", () => ({
  functionHeaders: async () => ({ "Content-Type": "application/json" }),
}));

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

    render(<StructuredItinerary data={makeItinerary()} />);
    openDays();

    // The comment box, without a vote: "Request a change".
    const card = cardOf("Moab Diner");
    fireEvent.click(within(card).getByTitle("Request a change"));
    fireEvent.change(within(card).getByRole("textbox"), { target: { value: "somewhere fancier" } });
    fireEvent.click(within(card).getByRole("button", { name: /Submit/ }));

    await screen.findByText("Sunset Grill");

    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.itemType).toBe("structured-dining");
    expect(body.itemPrice).toBe("$10–$15/person");
    expect(body.feedback).toEqual({ vote: null, comment: "somewhere fancier" });

    const swapped = cardOf("Sunset Grill");
    await waitFor(() => expect(within(swapped).getByText("$60–$90/person")).toBeInTheDocument());
    expect(within(swapped).queryByText("$10–$15/person")).not.toBeInTheDocument();
    const link = within(swapped).getAllByRole("link").map(a => a.getAttribute("href"));
    expect(link).toEqual([newUrl]);
    expect(screen.queryByText("Moab Diner")).not.toBeInTheDocument();
  });
});
