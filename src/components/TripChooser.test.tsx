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
      { title: "Sunrise at Delicate Arch", effort: "5:30am start · 3 miles", photo: photo("arch") },
      { title: "Canyonlands trails", effort: "Full day on foot", photo: photo("canyon") },
      { title: "Dark-sky stargazing", effort: "Late night", photo: null },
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
    expect(screen.getByText("5:30am start · 3 miles")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Ana Ruiz" }).length).toBeGreaterThan(0);
    expect(screen.getByText("Photos from Google Maps")).toBeInTheDocument();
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

  it("passes on an option not written yet, saying why, and swaps it", () => {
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
    fireEvent.click(screen.getByRole("button", { name: "Wrong time of year" }));
    fireEvent.change(screen.getByRole("textbox", { name: "What's not right about it?" }), {
      target: { value: "too cold in winter" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Swap for a new option" }));
    expect(onPass).toHaveBeenCalledWith(1, "replace", "Wrong time of year. too cold in winter");
  });

  it("keeps an option not written yet with a note, once there is one to keep", () => {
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
    const keep = screen.getByRole("button", { name: "Keep it, with that change" });
    expect(keep).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "What's not right about it?" }), {
      target: { value: "less driving" },
    });
    fireEvent.click(keep);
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
    expect(screen.getByRole("button", { name: "Swap for a new option" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Just remove it" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Keep it, with that change" })).not.toBeInTheDocument();
  });

  it("shows a note on its card, and holds the place of an option being swapped", () => {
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
      />,
    );
    expect(screen.getByText("less driving")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Glaciers/ })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Finding a new option…");
  });

  it("adds an option, with what they'd like in it", () => {
    const onAdd = vi.fn();
    render(
      <ItinerarySwitcher
        variants={[variant("a", "Desert", pictured())]}
        activeIndex={0}
        onSelect={vi.fn()}
        loadingVariants={{}}
        onAdd={onAdd}
        adding={1}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Finding another option…");
    fireEvent.click(screen.getByRole("button", { name: /Add an option/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "What should the new option be?" }), {
      target: { value: "somewhere warm " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Suggest one" }));
    expect(onAdd).toHaveBeenCalledWith("somewhere warm");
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
    expect(screen.queryByRole("button", { name: /Add an option/ })).not.toBeInTheDocument();
  });
});

