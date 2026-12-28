import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { StructuredItinerary } from "./StructuredItinerary";
import { mergeEditedItinerary } from "@/lib/itineraryEdit";
import { makeItinerary } from "@/test/fixtures/itinerary";

// The redesigned itinerary view must survive a whole-itinerary edit: the edit
// response goes through mergeEditedItinerary and the result must render the
// tabbed layout, not crash and not fall back to the legacy markdown renderer.

describe("StructuredItinerary design", () => {
  it("renders the redesigned tabbed layout from generated data", () => {
    render(<StructuredItinerary data={makeItinerary()} />);

    // Tab navigation is the signature of the new design
    expect(screen.getByRole("button", { name: "Overview" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Days (2)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bookings" })).toBeInTheDocument();

    // Overview content
    expect(screen.getByText("Moab, Utah")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Highlights" })).toBeInTheDocument();
    expect(screen.getByText("Sunrise at Delicate Arch")).toBeInTheDocument();
    expect(screen.getByText("$1,400–$2,100")).toBeInTheDocument();
    // Flights and stays are booked from the Bookings tab, not repeated here
    expect(screen.queryByRole("heading", { name: "Flights" })).toBeNull();
    expect(screen.queryByText("Desert Lodge")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Bookings" }));
    expect(screen.getByRole("heading", { name: "Flights" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Where to stay" })).toBeInTheDocument();
    expect(screen.getByText("Desert Lodge")).toBeInTheDocument();
    expect(screen.getByText("Arches timed entry")).toBeInTheDocument();
  });

  it("sums up every day on the overview, and opens the one picked", () => {
    window.scrollTo = vi.fn() as typeof window.scrollTo;
    render(<StructuredItinerary data={makeItinerary()} />);
    expect(screen.getByRole("heading", { name: "Trip summary" })).toBeInTheDocument();
    expect(screen.getByText(/Arches scenic drive/)).toBeInTheDocument();
    expect(screen.getByText(/Mesa Arch sunrise/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Open day 2: Canyonlands Island in the Sky" }));
    expect(screen.getByRole("button", { name: /^Day 2/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("says what weather to expect at the top of the overview", () => {
    render(<StructuredItinerary data={makeItinerary()} />);
    expect(screen.getByText(/Warm, dry days around 75°F \(24°C\)/)).toBeInTheDocument();
  });

  it("splits an older whole-party budget into each person's share", () => {
    render(<StructuredItinerary data={makeItinerary()} tripPreferences={{ travelers: "friends", groupSize: 6 }} />);
    expect(screen.getByText(/Estimated for 6 people: each line is the cost for everyone/)).toBeInTheDocument();
    expect(screen.getByText("Total").textContent).toBe("Total per person");
    expect(screen.getByText("≈ $230–$350")).toBeInTheDocument();
    expect(screen.getByText("$1,400–$2,100 for all 6")).toBeInTheDocument();
    expect(screen.getByText(/≈ \$230–\$350 per person/)).toBeInTheDocument();
  });

  it("gives a total in two currencies and parts as one share in dollars", () => {
    const data = makeItinerary();
    data.budget.total = "C$4,150–$6,050 plus $2,000–$2,800 flights";
    data.summary.totalBudget = data.budget.total;
    data.budget.items = [{ category: "Accommodation", range: "C$2,000–C$3,000" }];
    render(<StructuredItinerary data={data} tripPreferences={{ travelers: "friends", groupSize: 4 }} />);
    expect(screen.getByText("≈ $1,250–$1,790")).toBeInTheDocument();
    expect(screen.getByText("≈ $4,990–$7,160 for all 4")).toBeInTheDocument();
    expect(screen.getByText("≈ $1,440–$2,160")).toBeInTheDocument();
    expect(screen.queryByText(/C\$/)).toBeNull();
  });

  it("shows a per-person budget per person, with the group's total beside it", () => {
    const data = makeItinerary();
    data.budget.perPerson = true;
    render(<StructuredItinerary data={data} tripPreferences={{ travelers: "friends", groupSize: 6 }} />);
    expect(screen.getByText("Per person, with shared costs like the stay split evenly")).toBeInTheDocument();
    expect(screen.getByText("Total").textContent).toBe("Total per person");
    expect(screen.getByText("≈ $8,400–$12,600 for all 6")).toBeInTheDocument();
    expect(screen.getByText(/\$1,400–\$2,100 per person/)).toBeInTheDocument();
    expect(screen.queryByText(/each line is the cost for everyone/)).toBeNull();
  });

  it("leaves out Before you go when every note is on a day", () => {
    const data = makeItinerary();
    data.summary.assumptions = ["Day 1: Arrive and check in early, since the timed-entry slot starts at 4 PM."];
    render(<StructuredItinerary data={data} />);
    expect(screen.queryByText("Before you go")).toBeNull();
    expect(screen.queryByText(/on the days they apply to/)).toBeNull();
  });

  it("says nothing about head count when who is going is unknown", () => {
    render(<StructuredItinerary data={makeItinerary()} />);
    expect(screen.queryByText(/Estimated for/)).toBeNull();
    expect(screen.getByText("Total").textContent).toBe("Total");
  });

  it("leaves the weather line out on trips generated before it existed", () => {
    const data = makeItinerary();
    delete data.summary.weather;
    render(<StructuredItinerary data={data} />);
    expect(screen.getByText("Moab, Utah")).toBeInTheDocument();
    expect(screen.queryByText(/Weather:/)).toBeNull();
  });

  it("leads each day with its title and place, without the overview prose", () => {
    render(<StructuredItinerary data={makeItinerary()} />);

    fireEvent.click(screen.getByRole("button", { name: "Days (2)" }));
    expect(screen.getByRole("heading", { name: "Arrival and Arches at golden hour" })).toBeInTheDocument();
    expect(screen.queryByText(/A soft landing: check in first/)).not.toBeInTheDocument();
  });

  it("still renders a day that has no overview (pre-field itineraries)", () => {
    const data = makeItinerary();
    delete data.days[0].overview;
    render(<StructuredItinerary data={data} />);

    fireEvent.click(screen.getByRole("button", { name: "Days (2)" }));
    expect(screen.getByRole("heading", { name: "Arrival and Arches at golden hour" })).toBeInTheDocument();
    expect(screen.queryByText(/A soft landing/)).not.toBeInTheDocument();
  });

  it("shows each day's date when the trip was planned on exact dates", () => {
    render(<StructuredItinerary
      data={makeItinerary()}
      tripPreferences={{ dateFlexibility: "strict", startDate: "2027-07-14", endDate: "2027-07-15" }}
    />);

    fireEvent.click(screen.getByRole("button", { name: "Days (2)" }));
    expect(screen.getByRole("button", { name: /^Day 1 · Wed, Jul 14/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Day 2 · Thu, Jul 15/ })).toBeInTheDocument();
    expect(screen.getByText(/^Wednesday, July 14 · /)).toBeInTheDocument();
  });

  it("puts the traveler's own dates in the overview, not the recommended season", () => {
    const { rerender } = render(<StructuredItinerary
      data={makeItinerary()}
      tripPreferences={{ dateFlexibility: "strict", startDate: "2027-07-14", endDate: "2027-07-15" }}
    />);
    expect(screen.getByText(/ · Jul 14–15, 2027 · /)).toBeInTheDocument();
    expect(screen.queryByText(/Late March to early May/)).toBeNull();
    expect(screen.getByText("Wed, Jul 14")).toBeInTheDocument();

    rerender(<StructuredItinerary
      data={makeItinerary()}
      tripPreferences={{ dateFlexibility: "strict", flexibleDays: 2, startDate: "2027-07-14", endDate: "2027-07-15" }}
    />);
    expect(screen.getByText(/Jul 14–15, 2027 \(± 2 days\)/)).toBeInTheDocument();
    expect(screen.queryByText("Wed, Jul 14")).toBeNull();

    rerender(<StructuredItinerary data={makeItinerary()} />);
    expect(screen.getByText(/Late March to early May/)).toBeInTheDocument();
  });

  it("folds a trip with several bases to its places, each opening to its days", () => {
    const data = makeItinerary();
    const stay = data.accommodation[0];
    data.accommodation = [{ ...stay, location: "Moab", nights: 1 }, { ...stay, location: "Green River", nights: 1 }];
    data.days[1].transitNote = "An hour by car";
    render(<StructuredItinerary data={data} />);
    const day2 = () => screen.queryByRole("button", { name: /^Open day 2/ });
    const base = screen.getByRole("button", { name: /Green River/ });
    expect(base).toHaveAttribute("aria-expanded", "false");
    expect(day2()).toBeNull();
    // How to get there is said without opening it.
    expect(screen.getByText("An hour by car")).toBeVisible();

    fireEvent.click(base);
    expect(day2()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Open day 1/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all days" }));
    expect(screen.getByRole("button", { name: /^Open day 1/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide days" }));
    expect(day2()).toBeNull();
  });

  it("remembers which things to confirm were ticked", () => {
    const data = makeItinerary();
    const note = "Confirm the park shuttle is running before any activity.";
    data.summary.assumptions = [note, "Traveling as a pair"];
    const { unmount } = render(<StructuredItinerary data={data} />);
    // Plain notes are not things to tick.
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    fireEvent.click(screen.getByRole("checkbox", { name: note }));
    unmount();
    render(<StructuredItinerary data={data} />);
    expect(screen.getByRole("checkbox", { name: note })).toBeChecked();
    window.localStorage.clear();
  });

  it("keeps day numbers only when the dates are flexible or unset", () => {
    const { unmount } = render(<StructuredItinerary
      data={makeItinerary()}
      tripPreferences={{ dateFlexibility: "strict", flexibleDays: 2, startDate: "2027-07-14", endDate: "2027-07-15" }}
    />);
    fireEvent.click(screen.getByRole("button", { name: "Days (2)" }));
    expect(screen.queryByText(/Jul 14/)).toBeNull();
    unmount();

    render(<StructuredItinerary data={makeItinerary()} tripPreferences={{ dateFlexibility: "month", targetMonth: "July" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Days (2)" }));
    expect(screen.queryByText(/ · (Mon|Tue|Wed|Thu|Fri|Sat|Sun)/)).toBeNull();
  });

  it("renders identically from a model edit response run through the merge path", () => {
    const previous = makeItinerary();

    // A realistic edit-itinerary response: planning stripped server-side, but
    // the model wrapped the JSON in a fence and dropped the sources field.
    const edited = makeItinerary();
    delete edited.sources;
    edited.days[1].title = "Canyonlands and a river swim";
    const responseBody = "```json\n" + JSON.stringify(edited) + "\n```";

    const merged = mergeEditedItinerary(responseBody, previous);
    expect(merged).not.toBeNull();

    render(<StructuredItinerary data={merged!} />);

    expect(screen.getByRole("button", { name: "Overview" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Days (2)" })).toBeInTheDocument();
    expect(screen.getByText("Moab, Utah")).toBeInTheDocument();
    expect(screen.getByText("Sunrise at Delicate Arch")).toBeInTheDocument();
  });
});

describe("hotel booking links", () => {
  const withHotels = () => {
    const data = makeItinerary();
    data.accommodation = [{
      location: "Tahoe City",
      nights: 3,
      options: [
        { name: "Pepper Tree Inn", type: "Hotel", pricePerNight: "$150", url: "https://example.com/shared", isPrimary: true,
          pages: { for: "Pepper Tree Inn", booking: "https://www.booking.com/hotel/us/pepper-tree-inn.html" } },
        { name: "Tahoe City Inn", type: "Hotel", pricePerNight: "$170", url: "https://example.com/shared", isPrimary: false,
          pages: { for: "Tahoe City Inn" } },
        { name: "Granlibakken", type: "Hotel", pricePerNight: "$250", url: "https://example.com/shared", isPrimary: false },
      ],
    }];
    return data;
  };

  it("shows a price's fine print as a note, not in the price", () => {
    const data = withHotels();
    data.accommodation[0].options[0].pricePerNight = "$0–$25 (campsite fee Bs 10–15 per person)";
    render(<StructuredItinerary data={data} />);
    fireEvent.click(screen.getByRole("button", { name: "Bookings" }));
    expect(screen.getByText("$0–$25")).toHaveTextContent(/^\$0–\$25\/night$/);
    expect(screen.getByText("Campsite fee Bs 10–15 per person")).toBeInTheDocument();
  });

  it("links each hotel only where it is listed, and says so where it is not", () => {
    // Places to stay are on the Bookings tab
    render(<StructuredItinerary data={withHotels()} stayPagesLoading />);
    fireEvent.click(screen.getByRole("button", { name: "Bookings" }));

    // Only Pepper Tree is on Booking.com, and its card and link open its own page
    const booking = screen.getAllByRole("link", { name: "Booking.com" });
    expect(booking).toHaveLength(1);
    expect(booking[0].getAttribute("href")).toMatch(/^https:\/\/www\.booking\.com\/hotel\/us\/pepper-tree-inn\.html/);
    expect(screen.getByRole("link", { name: /Pepper Tree Inn/ }).getAttribute("href")).toBe(booking[0].getAttribute("href"));
    // Tahoe City Inn is listed nowhere: no links, and its card is not a link
    expect(screen.getByText("Not listed on Booking.com or Expedia")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Tahoe City Inn/ })).toBeNull();
    // Granlibakken is still being looked up
    expect(screen.getByText("Finding this hotel on Booking.com and Expedia…")).toBeInTheDocument();
    // Hotels never link the rental sites, or the plan's own shared URL
    expect(screen.queryByRole("link", { name: "Airbnb" })).toBeNull();
    expect(document.querySelector('a[href="https://example.com/shared"]')).toBeNull();
  });
});
