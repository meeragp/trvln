import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { StructuredItinerary } from "./StructuredItinerary";
import { makeItinerary } from "@/test/fixtures/itinerary";
import { applyTripPictures, buildPicturesRequest } from "@/lib/tripPictures";
import { makeMontreal } from "@/test/fixtures/montreal";
import type { DayStop } from "@/lib/dayRoute";

// Leaflet needs a real layout engine; jsdom has none. The stub renders what
// the view hands the map, which is the contract under test here. The map
// itself is exercised in the browser.
vi.mock("./DayMap", () => ({
  default: ({ stops, onSelect, label }: { stops: DayStop[]; onSelect: (k: string) => void; label: string }) => (
    <div role="region" aria-label={label}>
      {stops.filter(s => s.coords).map(s => (
        <button key={s.key} onClick={() => onSelect(s.key)}>{`pin ${s.number}`}</button>
      ))}
    </div>
  ),
}));

afterEach(() => window.localStorage.clear());

const openDays = () => fireEvent.click(screen.getByRole("button", { name: /^Days \(/ }));

// Day 1 of the fixture, pinned: breakfast and the first activity sit in town,
// a short walk apart; the scenic drive is 15 km out.
const withCoords = () => {
  const data = makeItinerary();
  const [morning, afternoon, evening] = data.days[0].periods;
  morning.dining![0].coords = { lat: 38.5733, lng: -109.5498 };
  morning.activities[0].coords = { lat: 38.5760, lng: -109.5510 };
  afternoon.dining![0].coords = { lat: 38.5725, lng: -109.5505 };
  afternoon.activities[0].coords = { lat: 38.6858, lng: -109.5374 };
  evening.activities[0].coords = { lat: 38.7436, lng: -109.4993 };
  // Desert Bistro left unpinned: the lookup found nothing.
  return data;
};

describe("one-page day", () => {
  it("shows morning, afternoon and evening together, with jump links instead of tabs", () => {
    render(<StructuredItinerary data={makeItinerary()} />);
    openDays();

    for (const label of ["Morning", "Afternoon", "Evening"]) {
      expect(screen.getByRole("heading", { name: label })).toBeInTheDocument();
    }
    // Every part of the day is on the page at once.
    expect(screen.getByText("Arrive and check in")).toBeInTheDocument();
    expect(screen.getByText("Arches scenic drive")).toBeInTheDocument();
    expect(screen.getByText("Sunset at Delicate Arch viewpoint")).toBeInTheDocument();

    const jump = screen.getByRole("navigation", { name: "Jump to part of the day" });
    const links = within(jump).getAllByRole("link");
    expect(links.map(b => b.textContent)).toEqual(["Morning", "Afternoon", "Evening"]);
    expect(links[0]).toHaveAttribute("href", "#day-0-period-0");
    expect(links[0]).toHaveAttribute("aria-current", "location");

    // Meals are named by their hour, and breakfast opens the morning.
    expect(screen.getByText("Breakfast")).toBeInTheDocument();
    expect(screen.getByText("Lunch")).toBeInTheDocument();
    expect(screen.getByText("Dinner")).toBeInTheDocument();
    const morning = screen.getByRole("region", { name: "Morning" });
    const text = morning.textContent ?? "";
    expect(text.indexOf("Moab Diner")).toBeLessThan(text.indexOf("Arrive and check in"));
  });

  it("goes to the next day from the jump bar and from the end of the day", () => {
    window.scrollTo = vi.fn() as typeof window.scrollTo;
    const data = makeItinerary();
    render(<StructuredItinerary data={data} />);
    openDays();

    fireEvent.click(screen.getByRole("button", { name: `Next: Day 2, ${data.days[1].title}` }));
    expect(screen.getByRole("button", { name: /^Day\s?2(?!\d)/ })).toHaveAttribute("aria-pressed", "true");
    expect(window.scrollTo).toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: data.days[1].title })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: /^Day\s?1(?!\d)/ }));
    fireEvent.click(screen.getByRole("button", { name: `Next day: Day 2, ${data.days[1].title}` }));
    expect(screen.getByRole("button", { name: /^Day\s?2(?!\d)/ })).toHaveAttribute("aria-pressed", "true");

    // The last day leads nowhere.
    const last = data.days[data.days.length - 1];
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Day\\s?${last.dayNumber}(?!\\d)`) }));
    expect(screen.queryByRole("button", { name: /^Next/ })).not.toBeInTheDocument();
  });

  it("shows no map for an itinerary made before coordinates existed", () => {
    render(<StructuredItinerary data={makeItinerary()} />);
    openDays();
    expect(screen.queryByRole("region", { name: /^Map of day/ })).not.toBeInTheDocument();
    expect(screen.queryByText("Directions")).not.toBeInTheDocument();
  });

  it("maps the pinned stops, and marks a stop the map could not place", async () => {
    render(<StructuredItinerary data={withCoords()} />);
    openDays();

    const map = await screen.findByRole("region", { name: "Map of day 1: 5 stops in visit order" });
    expect(within(map).getAllByRole("button").map(b => b.textContent))
      .toEqual(["pin 1", "pin 2", "pin 3", "pin 4", "pin 5"]);
    expect(screen.getByRole("button", { name: "Stop 6, not on the map" })).toBeDisabled();
  });

  it("folds the map away, remembers it, and opens it again from a stop's number", async () => {
    const { unmount } = render(<StructuredItinerary data={withCoords()} />);
    openDays();
    await screen.findByRole("region", { name: /^Map of day 1/ });

    fireEvent.click(screen.getByRole("button", { name: "Hide map" }));
    expect(screen.queryByRole("region", { name: /^Map of day/ })).not.toBeInTheDocument();
    expect(screen.getByText("Map of 5 stops")).toBeInTheDocument();
    // The day's stops are all still listed.
    expect(screen.getByText("Arches scenic drive")).toBeInTheDocument();

    // Hidden on the next day, and on the next visit.
    fireEvent.click(screen.getByRole("button", { name: /^Day\s?2(?!\d)/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Day\s?1(?!\d)/ }));
    expect(screen.queryByRole("region", { name: /^Map of day/ })).not.toBeInTheDocument();
    unmount();
    render(<StructuredItinerary data={withCoords()} />);
    openDays();
    expect(screen.queryByRole("region", { name: /^Map of day/ })).not.toBeInTheDocument();

    // Asking to see a stop on the map opens it.
    fireEvent.click(screen.getByRole("button", { name: "Stop 2, show on map" }));
    expect(await screen.findByRole("region", { name: /^Map of day 1/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide map" })).toHaveAttribute("aria-expanded", "true");
  });

  it("links each pinned leg to directions, as a walk when it is short", async () => {
    render(<StructuredItinerary data={withCoords()} />);
    openDays();
    await screen.findByRole("region", { name: /^Map of day 1/ });

    const walk = screen.getByRole("link", { name: "Directions from Moab Diner to Arrive and check in" });
    expect(walk.getAttribute("href")).toContain("travelmode=walking");
    const drive = screen.getByRole("link", { name: "Directions from Quesadilla Mobilla to Arches scenic drive" });
    expect(drive.getAttribute("href")).not.toContain("travelmode");
    // No leg into an unpinned stop.
    expect(screen.queryByRole("link", { name: /to Desert Bistro$/ })).not.toBeInTheDocument();
  });

  it("highlights a card when its pin is tapped", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    render(<StructuredItinerary data={withCoords()} />);
    openDays();
    const map = await screen.findByRole("region", { name: /^Map of day 1/ });

    fireEvent.click(within(map).getByRole("button", { name: "pin 4" }));
    const card = document.getElementById("stop-d0-p1-a0")!;
    expect(card.className).toContain("ring-2");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("opens a highlight at its day and stop, and leaves out-of-plan ones unlinked", () => {
    Element.prototype.scrollIntoView = vi.fn();
    window.scrollTo = vi.fn() as typeof window.scrollTo;
    const data = withCoords();
    data.pictures = applyTripPictures(data, buildPicturesRequest(data), {
      moments: [
        { title: "Mesa Arch at sunrise", effort: "5:30am start", dayNumber: 2, stop: "Mesa Arch sunrise" },
        { title: "Arches at golden hour", dayNumber: 1 },
        { title: "Somewhere unplaced" },
      ],
      days: [],
    }).pictures;
    render(<StructuredItinerary data={data} />);

    expect(screen.queryByRole("button", { name: /^Somewhere unplaced/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Mesa Arch at sunrise: show it in the day plan" }));
    expect(screen.getByRole("button", { name: /^Day 2/ })).toHaveAttribute("aria-pressed", "true");
    expect(document.getElementById("stop-d1-p0-a0")!.className).toContain("ring-2");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Overview" }));
    fireEvent.click(screen.getByRole("button", { name: "Arches at golden hour: show it in the day plan" }));
    expect(screen.getByRole("button", { name: /^Day 1/ })).toHaveAttribute("aria-pressed", "true");
    expect(window.scrollTo).toHaveBeenCalled();
  });

  it("gives a highlight its photo across the card, and other stops a picture of their kind", () => {
    const data = withCoords();
    const photo = { name: "places/abc/photos/def", placeId: "abc", attributions: [] };
    data.pictures = applyTripPictures(data, buildPicturesRequest(data), {
      moments: [{ title: "Delicate Arch at sunset", dayNumber: 1, stop: "Sunset at Delicate Arch viewpoint", photo }],
      days: [],
    }).pictures;
    render(<StructuredItinerary data={data} />);
    openDays();

    const highlight = document.getElementById("stop-d0-p2-a0")!;
    expect(within(highlight).getByRole("img", { name: "Delicate Arch at sunset" })).toBeInTheDocument();
    expect(within(highlight).getByText("Trip highlight")).toBeInTheDocument();
    expect(screen.getAllByText("Trip highlight")).toHaveLength(1);

    const family = (id: string) => document.getElementById(id)!.querySelector("[data-family]")?.getAttribute("data-family");
    expect(family("stop-d0-p1-a0")).toBe("outdoors");
    expect(family("stop-d0-p1-dine0")).toBe("food");
    // Checking in is an errand: no tinted picture.
    expect(family("stop-d0-p0-a0")).toBeUndefined();
  });

  it("shows a stop's own photo in place of its icon, credits it, and says which day is open", () => {
    const data = withCoords();
    data.days[0].periods[1].activities[0].coords!.placeId = "arches";
    data.stopPhotos = { arches: { name: "places/arches/photos/a", placeId: "arches", attributions: [{ displayName: "Ana" }] } };
    const onDayShown = vi.fn();
    render(<StructuredItinerary data={data} onDayShown={onDayShown} />);
    expect(onDayShown).not.toHaveBeenCalled();
    openDays();
    expect(onDayShown).toHaveBeenCalledWith(0);
    const card = document.getElementById("stop-d0-p1-a0")!;
    expect(card.querySelector("img")?.getAttribute("src")).toContain(encodeURIComponent("places/arches/photos/a"));
    expect(card.querySelector("[data-family]")).toBeNull();
    expect(screen.getByText(/Stops by Ana/)).toBeInTheDocument();
  });

  it("keeps locked days free of maps and route numbers", () => {
    const data = withCoords();
    data.days[0] = { ...data.days[0], periods: [], locked: true };
    render(<StructuredItinerary data={data} onUnlockRequest={() => {}} />);
    openDays();
    expect(screen.queryByRole("region", { name: /^Map of day/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Jump to part of the day" })).not.toBeInTheDocument();
  });
});

describe("assumptions", () => {
  const withNotes = () => {
    const data = makeItinerary();
    data.summary.assumptions = [
      "Traveling as a pair",
      "Desert Bistro takes reservations and should be booked several days in advance.",
      "Delicate Arch trail has no shade; check the forecast and start before 4 p.m. in summer heat.",
      "Two restaurants showed conflicting hours in the research and have been excluded.",
    ];
    return data;
  };

  it("keeps trip-wide notes on the overview and links to the days that carry the rest", () => {
    render(<StructuredItinerary data={withNotes()} />);
    expect(screen.getByText("Traveling as a pair")).toBeInTheDocument();
    expect(screen.queryByText(/Desert Bistro takes reservations/)).not.toBeInTheDocument();
    // Notes about the research itself are not shown at all.
    expect(screen.queryByText(/have been excluded/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Day 1" }));
    expect(screen.getByText(/Desert Bistro takes reservations/)).toBeInTheDocument();
    expect(screen.getByText(/Delicate Arch trail has no shade/)).toBeInTheDocument();
  });
});

describe("a note on a stop", () => {
  it("is said once, at the foot of the stop's card", () => {
    const data = makeItinerary();
    const drive = data.days[0].periods[1].activities[0];
    drive.description = "A loop past Balanced Rock and the Windows. Timed entry is required — book your slot ahead; the research says slots sell out.";
    drive.cost = "$30/vehicle; confirm current fee at the gate";
    data.summary.assumptions = ["Day 1: Arches scenic drive pullouts fill by 10 a.m. in spring, so start early."];
    render(<StructuredItinerary data={data} />);
    openDays();

    const card = document.getElementById("stop-d0-p1-a0")!;
    const text = card.textContent ?? "";
    // The note, without its "Day 1:" label, inside the card.
    expect(within(card).getByText("Arches scenic drive pullouts fill by 10 a.m. in spring, so start early.")).toBeInTheDocument();
    // The description and the price no longer repeat it.
    expect(text).toContain("A loop past Balanced Rock and the Windows.");
    expect(text).not.toContain("book your slot ahead");
    expect(text).toContain("$30/vehicle");
    expect(text).not.toContain("confirm current fee");
  });

  it("is not shown when the Bookings tab already has it", () => {
    const data = makeItinerary();
    data.summary.assumptions = ["Day 1: Book the Arches timed entry as soon as slots open."];
    render(<StructuredItinerary data={data} />);
    expect(screen.queryByText(/Book the Arches timed entry/)).not.toBeInTheDocument();
    openDays();
    expect(screen.queryByText(/Book the Arches timed entry/)).not.toBeInTheDocument();
  });
});

describe("stop cards", () => {
  it("make the whole card the link: its booking page, its own page, or a map search", () => {
    render(<StructuredItinerary data={makeItinerary()} />);
    openDays();

    // Bookable: the card books it
    expect(screen.getByRole("link", { name: "Book Arches scenic drive" }).getAttribute("href"))
      .toBe("https://www.recreation.gov/timed-entry/10088426");
    // Nothing to book: the card finds it on the map, near the day's town
    expect(screen.getByRole("link", { name: "Sunset at Delicate Arch viewpoint" }).getAttribute("href"))
      .toBe("https://www.google.com/maps/search/?api=1&query=Sunset%20at%20Delicate%20Arch%20viewpoint%20Moab");
    // A restaurant opens its own link
    expect(screen.getByRole("link", { name: "Moab Diner" }).getAttribute("href"))
      .toBe("https://www.google.com/maps/search/?api=1&query=Moab+Diner+Moab");
    // A hike opens the trail on AllTrails, not a map search
    fireEvent.click(screen.getByRole("button", { name: /^Day\s?2(?!\d)/ }));
    expect(new URL(screen.getByRole("link", { name: "Grand View Point trail" }).getAttribute("href")!).searchParams.get("q"))
      .toMatch(/^\\site:alltrails\.com Grand View Point trail /);
  });

  it("keep their votes and comment box working on top of the link", () => {
    render(<StructuredItinerary onSwapStop={() => {}} data={makeItinerary()} />);
    openDays();
    const card = screen.getByRole("link", { name: "Moab Diner" }).parentElement as HTMLElement;
    fireEvent.click(within(card).getByTitle("Request a change"));
    expect(within(card).getByRole("textbox")).toBeInTheDocument();
  });
});

describe("a holiday departure day (Montréal, Day 4)", () => {
  const openDay4 = (data = makeMontreal()) => {
    render(<StructuredItinerary data={data} />);
    openDays();
    fireEvent.click(screen.getByRole("button", { name: /^Day\s?4(?!\d)/ }));
  };
  const card = (id: string) => document.getElementById(id)!;

  it("shows no intro sentence or hours banner, and no hours caveat in a card", () => {
    openDay4();
    expect(screen.queryByText(/Sleep in/)).not.toBeInTheDocument();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.queryByText(/keep holiday hours/)).not.toBeInTheDocument();
    // What the card shows is its chip (the note is only the chip's screen-reader detail).
    const market = card("stop-d3-p0-a1").cloneNode(true) as HTMLElement;
    market.querySelectorAll(".sr-only").forEach(el => el.remove());
    expect(market.textContent).not.toContain("many stalls close early");
    expect(market.textContent).not.toContain("reduced holiday hours");
  });

  it("does not suggest a restaurant that is closed, and its alternative takes its place", () => {
    openDay4();
    expect(screen.queryByText("Patati Patata")).not.toBeInTheDocument();
    const lunch = card("stop-d3-p1-dine1");
    expect(within(lunch).getByText("Lunch")).toBeInTheDocument();
    expect(within(lunch).getByRole("button", { name: "Stop 4, show on map" })).toBeInTheDocument();
    expect(within(lunch).queryByText("Or")).not.toBeInTheDocument();
  });

  it("puts a status chip on each stop the hours are about", () => {
    openDay4();
    expect(within(card("stop-d3-p0-dine0")).getByText("Open Jan 1")).toBeInTheDocument();
    expect(within(card("stop-d3-p0-a1")).getByText("Hours may change")).toBeInTheDocument();
    expect(within(card("stop-d3-p0-a0")).queryByText(/Open|Closed|Hours may change/)).not.toBeInTheDocument();
  });

  it("shows no cost or duration that does not apply", () => {
    openDay4();
    const checkout = card("stop-d3-p0-a0").textContent ?? "";
    expect(checkout).not.toMatch(/Free|2 hours/);
    const flight = card("stop-d3-p2-a0").textContent ?? "";
    expect(flight).not.toContain("Free");
    // A real fare stays.
    expect(card("stop-d3-p1-a0").textContent).toContain("C$11.25");
  });

  it("shows the rating as a detail, not a sentence", () => {
    openDay4();
    const market = card("stop-d3-p0-a1");
    expect(market.textContent).not.toContain("Rated 4.7");
    expect(within(market).getByText("4.7", { exact: false })).toBeInTheDocument();
  });

  it("puts the meal's name inside its card, and gives the flight no section of its own", () => {
    openDay4();
    expect(within(card("stop-d3-p0-dine0")).getByText("Breakfast")).toBeInTheDocument();
    const jump = screen.getByRole("navigation", { name: "Jump to part of the day" });
    expect(within(jump).getAllByRole("link").map(a => a.textContent)).toEqual(["Morning", "Afternoon"]);
    expect(screen.queryByRole("heading", { name: "Evening" })).not.toBeInTheDocument();
    // The flight still ends the day.
    const afternoon = screen.getByRole("region", { name: "Afternoon" }).textContent ?? "";
    expect(afternoon.indexOf("STM 747 Bus to YUL")).toBeLessThan(afternoon.indexOf("Flight home from YUL"));
  });

  it("leads the day with its key facts instead of prose", () => {
    openDay4();
    const facts = document.querySelector('dl[aria-label="Day at a glance"]')!;
    const read = Array.from(facts.querySelectorAll("div")).map(d => `${d.querySelector("dt")!.textContent}: ${d.querySelector("dd")!.textContent}`);
    expect(read).toEqual(["Checkout: Morning", "Est. spend per person: C$28–52"]);
  });

  it("does not talk about how the plan was made", () => {
    openDay4();
    expect(card("stop-d3-p0-dine0").textContent).not.toContain("trimmed");
    expect(within(card("stop-d3-p0-dine0")).getByText(/^Grab a warm sesame bagel straight from the wood-fired oven\.$/)).toBeInTheDocument();
  });

  it("shows the first line of a description, and the rest on request", () => {
    const data = makeMontreal();
    data.days[3].periods[0].activities[1].description += " Pick up ice cider at the Québec producers' row.";
    openDay4(data);
    const market = card("stop-d3-p0-a1");
    expect(market.textContent).not.toContain("ice cider at the");
    fireEvent.click(within(market).getByRole("button", { name: "More" }));
    expect(within(market).getByRole("button", { name: "Less" })).toHaveAttribute("aria-expanded", "true");
    expect(market.textContent).toContain("Pick up ice cider at the Québec producers' row.");
  });
});
