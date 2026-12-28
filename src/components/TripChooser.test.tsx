import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { makeItinerary } from "@/test/fixtures/itinerary";
import { applyTripPictures, buildPicturesRequest } from "@/lib/tripPictures";
import { StructuredItinerary } from "@/components/StructuredItinerary";
import { ItinerarySwitcher } from "@/components/ItinerarySwitcher";
import { TripCompare } from "@/components/TripCompare";
import type { ItineraryVariant } from "@/pages/Index";
import type { PlacePhoto } from "@/types/itinerary";

const photo = (id: string): PlacePhoto => ({
  name: `places/P${id}/photos/${id}`,
  placeId: `P${id}`,
  attributions: [{ displayName: "Ana Ruiz", uri: "https://maps.google.com/maps/contrib/1" }],
});

const pictured = () => {
  const data = makeItinerary();
  return applyTripPictures(data, buildPicturesRequest(data), {
    moments: [
      { title: "Sunrise at Delicate Arch", effort: "5:30am start · 3 miles", dayNumber: 1, stop: "Sunset at Delicate Arch viewpoint", photo: photo("arch") },
      { title: "Canyonlands trails", effort: "Full day on foot", dayNumber: 2, photo: photo("canyon") },
      { title: "Dark-sky stargazing", effort: "Late night", dayNumber: 2, stop: "Stargazing at Dead Horse Point", photo: null },
    ],
    days: [
      { dayNumber: 1, effort: "Flights + 2h drive", photo: null, travel: { from: "Home", to: "Moab, Utah", mode: "flight" } },
      { dayNumber: 2, effort: "Full day on foot · hot", photo: photo("mesa"), travel: null },
    ],
  });
};

const variant = (id: string, name: string, structuredData?: ReturnType<typeof pictured>): ItineraryVariant => ({
  id, name, emoji: "🏜️", tagline: `${name} tagline`,
  content: structuredData ? JSON.stringify(structuredData) : "",
  structuredData,
});

describe("trip chooser", () => {
  it("shows the highlights as photos with what each asks, crediting the photographers", () => {
    render(<StructuredItinerary data={pictured()} />);
    expect(screen.getByRole("img", { name: "Sunrise at Delicate Arch" })).toHaveAttribute(
      "src", expect.stringContaining("place-photo?name=places%2FParch%2Fphotos%2Farch"),
    );
    expect(screen.getByText("(5:30am start · 3 miles)")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Ana Ruiz" }).length).toBeGreaterThan(0);
    expect(screen.getByText(/^Photos from Google Maps/)).toBeInTheDocument();
    // The plain list is gone once the moments are in.
    expect(screen.queryByText("Backcountry trails in Canyonlands")).not.toBeInTheDocument();
  });

  it("keeps the plain highlights until pictures arrive", () => {
    render(<StructuredItinerary data={makeItinerary()} />);
    expect(screen.getByText("Backcountry trails in Canyonlands")).toBeInTheDocument();
  });

  it("draws a travel day as its journey, with its effort on its card", () => {
    render(<StructuredItinerary data={pictured()} />);
    fireEvent.click(screen.getByRole("button", { name: "Days (2)" }));
    const strip = screen.getByRole("button", { name: /^Day\s?1(?!\d)/ });
    expect(within(strip).getByText("Flights + 2h drive")).toBeInTheDocument();
    expect(within(strip).getByText("from Home")).toBeInTheDocument();
    expect(within(strip).getByText("Moab")).toBeInTheDocument();
    // Said once, on the card, not again in the open day's header.
    expect(screen.getAllByText("Flights + 2h drive")).toHaveLength(1);
  });

  it("puts each trip's cover photo and place on its card", () => {
    const onSelect = vi.fn();
    render(
      <ItinerarySwitcher
        variants={[variant("a", "Desert", pictured()), variant("b", "Coast")]}
        activeIndex={0}
        onSelect={onSelect}
        loadingVariants={{}}
      />,
    );
    const desert = screen.getByRole("button", { name: /Desert/ });
    expect(within(desert).getByRole("img")).toHaveAttribute("src", expect.stringContaining("Parch"));
    expect(within(desert).getByText("Moab, Utah")).toBeInTheDocument();
    // A trip not written yet shows its tagline where the photo will be.
    expect(screen.getByText("Coast tagline")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Coast/ }));
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it("marks the option being planned beside its name, before anything is written", () => {
    render(
      <ItinerarySwitcher
        variants={[variant("a", "Desert", pictured()), variant("b", "Coast"), variant("c", "Glaciers")]}
        activeIndex={0}
        onSelect={vi.fn()}
        loadingVariants={{ b: true }}
      />,
    );
    const coast = screen.getByRole("button", { name: /Coast/ });
    expect(within(coast).getByRole("img", { name: "Planning this trip" })).toBeInTheDocument();
    expect(within(coast).getByText("Coast tagline")).toBeInTheDocument();
    expect(screen.getAllByRole("img", { name: "Planning this trip" })).toHaveLength(1);
  });

  it("marks options waiting to be planned, and ready ones until they are opened", () => {
    const card = (name: RegExp) => within(screen.getByRole("button", { name }));
    const props = {
      variants: [variant("a", "Desert", pictured()), variant("b", "Coast", pictured()), variant("c", "Glaciers")],
      onSelect: vi.fn(),
      loadingVariants: {},
    };
    const { rerender } = render(<ItinerarySwitcher {...props} activeIndex={0} unopened={{ b: true }} />);
    expect(card(/Coast/).getByRole("img", { name: "Ready to open" })).toBeInTheDocument();
    expect(card(/Glaciers/).getByRole("img", { name: "Not planned yet" })).toBeInTheDocument();
    expect(card(/Desert/).queryByRole("img", { name: /Ready|Not planned/ })).not.toBeInTheDocument();
    rerender(<ItinerarySwitcher {...props} activeIndex={1} unopened={{ b: true }} />);
    expect(screen.queryByRole("img", { name: "Ready to open" })).not.toBeInTheDocument();
    // A shared trip's viewer gets no marks.
    rerender(<ItinerarySwitcher {...props} activeIndex={0} />);
    expect(screen.queryByRole("img", { name: /Ready|Not planned/ })).not.toBeInTheDocument();
  });

  it("sets the trips' moments side by side, and opens or starts one", () => {
    const onOpen = vi.fn();
    render(
      <TripCompare
        variants={[variant("a", "Desert", pictured()), variant("b", "Coast")]}
        loadingVariants={{}}
        onOpen={onOpen}
      />,
    );
    const desert = screen.getByRole("region", { name: /Desert/ });
    expect(within(desert).getByText("Canyonlands trails")).toBeInTheDocument();
    expect(within(desert).getByText("Full day on foot")).toBeInTheDocument();
    fireEvent.click(within(desert).getByRole("button", { name: "Open this trip" }));
    expect(onOpen).toHaveBeenCalledWith(0);
    const coast = screen.getByRole("region", { name: /Coast/ });
    fireEvent.click(within(coast).getByRole("button", { name: "Plan this trip" }));
    expect(onOpen).toHaveBeenCalledWith(1);
  });

  it("passes on an option in one tap, or in their words, and swaps it", () => {
    const onPass = vi.fn();
    render(
      <ItinerarySwitcher
        variants={[variant("a", "Desert", pictured()), variant("b", "Glaciers")]}
        activeIndex={0}
        onSelect={vi.fn()}
        loadingVariants={{}}
        onPass={onPass}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Not feeling Glaciers?" }));
    // Typing is there only when asked for.
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Wrong season" }));
    fireEvent.click(screen.getByRole("button", { name: "Something else" }));
    fireEvent.change(screen.getByRole("textbox", { name: "In your words" }), { target: { value: "too cold in winter" } });
    fireEvent.click(screen.getByRole("button", { name: "Swap for another" }));
    expect(onPass).toHaveBeenCalledWith(1, "replace", "Wrong season. too cold in winter");
  });

  it("swaps with no reason at all, or removes", () => {
    const onPass = vi.fn();
    render(
      <ItinerarySwitcher
        variants={[variant("a", "Desert", pictured()), variant("b", "Glaciers")]}
        activeIndex={0}
        onSelect={vi.fn()}
        loadingVariants={{}}
        onPass={onPass}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Not feeling Glaciers?" }));
    fireEvent.click(screen.getByRole("button", { name: "Swap for another" }));
    expect(onPass).toHaveBeenLastCalledWith(1, "replace", "");
    fireEvent.click(screen.getByRole("button", { name: "Not feeling Desert?" }));
    fireEvent.click(screen.getByRole("button", { name: "Over budget" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(onPass).toHaveBeenLastCalledWith(0, "remove", "Over budget");
  });

  it("offers keeping an option not written yet once they've said what to change", () => {
    const onPass = vi.fn();
    render(
      <ItinerarySwitcher
        variants={[variant("a", "Desert", pictured()), variant("b", "Volcano")]}
        activeIndex={0}
        onSelect={vi.fn()}
        loadingVariants={{}}
        onPass={onPass}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Not feeling Volcano?" }));
    fireEvent.click(screen.getByRole("button", { name: "Something else" }));
    expect(screen.queryByRole("button", { name: "Keep it, with this change" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "In your words" }), { target: { value: "less driving" } });
    fireEvent.click(screen.getByRole("button", { name: "Keep it, with this change" }));
    expect(onPass).toHaveBeenCalledWith(1, "note", "less driving");
  });

  it("offers no note for a written option, and no removing the last one", () => {
    render(
      <ItinerarySwitcher
        variants={[variant("a", "Desert", pictured())]}
        activeIndex={0}
        onSelect={vi.fn()}
        loadingVariants={{}}
        onPass={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Not feeling Desert?" }));
    fireEvent.click(screen.getByRole("button", { name: "Something else" }));
    fireEvent.change(screen.getByRole("textbox", { name: "In your words" }), { target: { value: "x" } });
    expect(screen.getByRole("button", { name: "Swap for another" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Keep it, with this change" })).not.toBeInTheDocument();
  });

  it("shows a note on its card, and holds the place of options being found", () => {
    render(
      <ItinerarySwitcher
        variants={[
          variant("a", "Desert", pictured()),
          { ...variant("b", "Volcano"), note: "less driving" },
          variant("c", "Glaciers"),
        ]}
        activeIndex={0}
        onSelect={vi.fn()}
        loadingVariants={{}}
        onPass={vi.fn()}
        replacing={{ c: true }}
        adding={1}
      />,
    );
    expect(screen.getByText(/less driving/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Glaciers/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole("status").map(s => s.textContent)).toEqual(["Finding a new option…", "Finding another option…"]);
  });

  it("adds an option from the + after the last card, with what they'd like in it", () => {
    const onAdd = vi.fn();
    render(
      <ItinerarySwitcher
        variants={[variant("a", "Desert", pictured()), variant("b", "Coast"), variant("c", "Glaciers")]}
        activeIndex={0}
        onSelect={vi.fn()}
        loadingVariants={{}}
        onPass={vi.fn()}
        onAdd={onAdd}
      />,
    );
    // One +, ending the row right after the last card.
    const plus = screen.getByRole("button", { name: "Add another option" });
    const lastCard = screen.getByRole("button", { name: /Glaciers/, pressed: false }).parentElement!;
    expect(lastCard.nextElementSibling).toBe(plus);
    fireEvent.click(plus);
    fireEvent.change(screen.getByRole("textbox", { name: "Anything in particular?" }), { target: { value: "somewhere warm " } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(onAdd).toHaveBeenCalledWith("somewhere warm");
  });

  it("puts the + after the option being found, and leaves it out at the cap", () => {
    const { rerender } = render(
      <ItinerarySwitcher
        variants={[variant("a", "Desert", pictured()), variant("b", "Coast")]}
        activeIndex={0}
        onSelect={vi.fn()}
        loadingVariants={{}}
        adding={1}
        onAdd={vi.fn()}
      />,
    );
    expect(screen.getByRole("status").nextElementSibling).toBe(screen.getByRole("button", { name: "Add another option" }));
    rerender(
      <ItinerarySwitcher
        variants={[variant("a", "Desert", pictured()), variant("b", "Coast")]}
        activeIndex={0}
        onSelect={vi.fn()}
        loadingVariants={{}}
      />,
    );
    expect(screen.queryByRole("button", { name: "Add another option" })).not.toBeInTheDocument();
  });

  it("gives a shared trip's viewer no way to pass on or add options", () => {
    render(
      <ItinerarySwitcher
        variants={[variant("a", "Desert", pictured()), variant("b", "Coast")]}
        activeIndex={0}
        onSelect={vi.fn()}
        loadingVariants={{}}
      />,
    );
    expect(screen.queryByRole("button", { name: /^Not feeling/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add another option" })).not.toBeInTheDocument();
  });
});

