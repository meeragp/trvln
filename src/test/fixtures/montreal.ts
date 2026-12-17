import type { ItineraryData } from "@/types/itinerary";
import { makeItinerary } from "./itinerary";

// A departure day as the generator writes one today (Montréal, Day 4, on New
// Year's Day): the holiday-hours caveat said in the overview, in a day note,
// in a stop note and inside descriptions; facts (a rating, opening hours) in
// description prose; checkout and the flight as ordinary activities with
// "2 hours · Free"; and an evening holding nothing but the flight.
export const makeMontreal = (): ItineraryData => {
  const base = makeItinerary();
  return {
    ...base,
    summary: {
      ...base.summary,
      destination: "Montréal, Québec",
      duration: "4 days",
      assumptions: [
        "Day 4: It's New Year's Day, so many Montréal shops, cafés and markets keep holiday hours or close.",
        "Day 4: Jean-Talon Market may have reduced holiday hours on January 1, with many stalls closed.",
        "Day 4: Patati Patata is closed on New Year's Day.",
      ],
    },
    bookingChecklist: [],
    days: [
      // Days 1–3 stand in for the rest of the trip; only Day 4 is under test.
      base.days[0],
      base.days[1],
      { ...base.days[1], dayNumber: 3, title: "Old Montréal and the Lachine Canal" },
      {
        dayNumber: 4,
        title: "Jean-Talon Market and Departure",
        location: "Montréal",
        overview: "Sleep in: nothing is planned before 10am. Many shops and cafés keep holiday hours on New Year's Day, so the morning stays in Mile End and Little Italy.",
        periods: [
          {
            label: "Morning",
            activities: [
              {
                name: "Hotel checkout",
                mapQuery: "Hôtel Le Germain, Montréal",
                coords: { lat: 45.5004, lng: -73.5745 },
                description: "Check out of Hôtel Le Germain and leave your bags with the front desk.",
                duration: "2 hours",
                cost: "Free",
                tags: ["transit"],
              },
              {
                name: "Jean-Talon Market",
                mapQuery: "Marché Jean-Talon, Montréal",
                coords: { lat: 45.5363, lng: -73.6147 },
                description: "Wander the stalls of Little Italy's open-air market for maple butter, cheese and ice cider. Rated 4.7★ (32,000 reviews) on Google. On New Year's Day many stalls close early or stay shut.",
                duration: "1.5 hours",
                cost: "Free entry",
                tags: ["food", "shopping"],
              },
            ],
            dining: [
              {
                name: "St-Viateur Bagel",
                coords: { lat: 45.5226, lng: -73.6033 },
                description: "Grab a warm sesame bagel straight from the wood-fired oven, the bagel crawl trimmed to a single stop. Open 24 hours, including New Year's Day.",
                priceRange: "C$2–C$15/person",
                url: "https://stviateurbagel.com",
                isPrimary: true,
              },
            ],
          },
          {
            label: "Afternoon",
            activities: [
              {
                name: "STM 747 Bus to YUL",
                mapQuery: "Montréal-Trudeau International Airport",
                coords: { lat: 45.4706, lng: -73.7408 },
                description: "Ride the 747 express bus from downtown to the airport.",
                duration: "45–70 min",
                cost: "C$11.25",
                tags: ["transit"],
              },
            ],
            dining: [
              {
                name: "Patati Patata",
                coords: { lat: 45.5187, lng: -73.5794 },
                description: "A tiny Plateau diner for poutine and a burger before the airport.",
                priceRange: "C$12–C$20/person",
                isPrimary: true,
              },
              {
                name: "Schwartz's Deli",
                coords: { lat: 45.5161, lng: -73.5776 },
                description: "Smoked-meat sandwiches on rye at the Main's century-old counter.",
                priceRange: "C$15–C$25/person",
                isPrimary: false,
              },
            ],
          },
          {
            label: "Evening",
            activities: [
              {
                name: "Flight home from YUL",
                mapQuery: "Montréal-Trudeau International Airport",
                coords: { lat: 45.4706, lng: -73.7408 },
                description: "Fly home from Montréal-Trudeau.",
                duration: "Varies",
                cost: "Free",
                tags: ["transit"],
              },
            ],
            dining: [],
          },
        ],
      },
    ],
  };
};
