import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ItineraryOutput } from "./ItineraryOutput";
import { withoutIdea } from "@/lib/itineraryEdit";
import { makeItinerary } from "@/test/fixtures/itinerary";

const TITLE = "Swap a day for the Needles district";
const applyButton = () => screen.queryByRole("button", { name: `Apply it: ${TITLE}` });

describe("Also consider", () => {
  it("sits between the trip summary and the budget", () => {
    render(<ItineraryOutput itinerary="{}" isLoading={false} structuredData={makeItinerary()} />);
    const headings = screen.getAllByRole("heading", { level: 4 }).map(h => h.textContent);
    const at = headings.indexOf("Also consider");
    expect(headings.slice(at - 1, at + 2)).toEqual(["Trip summary", "Also consider", "Budget"]);
  });

  it("asks for the idea as an edit, and holds the buttons while it runs", () => {
    const onEdit = vi.fn();
    const props = { itinerary: "{}", isLoading: false, structuredData: makeItinerary(), onEdit };
    const { rerender } = render(<ItineraryOutput {...props} />);
    fireEvent.click(applyButton()!);
    expect(onEdit).toHaveBeenCalledWith(expect.stringContaining(TITLE), TITLE);

    rerender(<ItineraryOutput {...props} isEditing />);
    expect(applyButton()).toBeDisabled();
    expect(applyButton()).toHaveTextContent("Applying…");
    rerender(<ItineraryOutput {...props} />);
    expect(applyButton()).toHaveTextContent("Apply it");
  });

  it("opens the unlock dialog on a preview trip instead of editing", () => {
    const onEdit = vi.fn();
    const onUnlockRequest = vi.fn();
    const data = { ...makeItinerary(), access: { level: "preview" } } as unknown as ReturnType<typeof makeItinerary>;
    render(<ItineraryOutput itinerary="{}" isLoading={false} structuredData={data} onEdit={onEdit} onUnlockRequest={onUnlockRequest} />);
    fireEvent.click(applyButton()!);
    expect(onUnlockRequest).toHaveBeenCalled();
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("can't be applied on a trip that can't be edited", () => {
    render(<ItineraryOutput itinerary="{}" isLoading={false} structuredData={makeItinerary()} readOnly />);
    expect(screen.getByText(TITLE)).toBeInTheDocument();
    expect(applyButton()).toBeNull();
  });

  it("drops an applied idea from the list", () => {
    expect(withoutIdea(makeItinerary(), TITLE).alternatives).toEqual([]);
  });
});
