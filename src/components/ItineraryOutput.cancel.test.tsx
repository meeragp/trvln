import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ItineraryOutput } from "./ItineraryOutput";
import { makeItinerary } from "@/test/fixtures/itinerary";

vi.mock("./DayMap", () => ({ default: () => null }));
vi.mock("@/lib/supabase", () => ({
  functionHeaders: async () => ({ "Content-Type": "application/json" }),
}));

const data = makeItinerary();
const page = (props: { isEditing?: boolean; onCancelEdit?: () => void }) => (
  <ItineraryOutput itinerary={JSON.stringify(data)} structuredData={data} isLoading={false} onEdit={() => {}} {...props} />
);
const box = () => screen.queryByPlaceholderText(/Add more food options/);
const cancel = () => screen.getByRole("button", { name: "Cancel" });

const startEdit = (onCancelEdit: () => void) => {
  const view = render(page({}));
  fireEvent.click(screen.getByLabelText("Request changes"));
  fireEvent.change(box()!, { target: { value: "add a trek" } });
  view.rerender(page({ isEditing: true, onCancelEdit }));
  return view;
};

describe("cancelling requested changes", () => {
  it("stops the running edit and keeps the request to reword", () => {
    const onCancelEdit = vi.fn();
    const view = startEdit(onCancelEdit);

    fireEvent.click(cancel());
    expect(onCancelEdit).toHaveBeenCalledTimes(1);

    view.rerender(page({}));
    expect(box()).toHaveValue("add a trek");

    // With nothing running, Cancel closes the box.
    fireEvent.click(cancel());
    expect(box()).not.toBeInTheDocument();
  });

  it("can still be cancelled once the box is closed", () => {
    const onCancelEdit = vi.fn();
    startEdit(onCancelEdit);
    fireEvent.click(screen.getByLabelText("Request changes"));
    expect(box()).not.toBeInTheDocument();

    fireEvent.click(cancel());
    expect(onCancelEdit).toHaveBeenCalledTimes(1);
  });

  it("clears and closes the box when the edit finishes", () => {
    const view = startEdit(vi.fn());
    view.rerender(page({}));
    expect(box()).not.toBeInTheDocument();
  });
});
