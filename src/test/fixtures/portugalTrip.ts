// A made-up ten-day trip with something for every part of the export:
// three bases, a long enough stay to stack, meals with alternatives, notes,
// flights, and a price in another currency. Prices and times are examples.

import type { DayPeriod, DiningOption, ItineraryActivity, ItineraryData, ItineraryDay } from "@/types/itinerary";
import type { TripSheetPreferences } from "@/lib/tripSheet";

const act = (name: string, description: string, duration?: string, cost?: string, more: Partial<ItineraryActivity> = {}): ItineraryActivity =>
  ({ name, description, duration, cost, ...more });
const eat = (name: string, priceRange: string, description: string, more: Partial<DiningOption> = {}): DiningOption =>
  ({ name, priceRange, description, isPrimary: true, ...more });
const or = (name: string, priceRange: string, description: string): DiningOption => eat(name, priceRange, description, { isPrimary: false });
const transit = { tags: ["transit"] };
const part = (label: string, activities: ItineraryActivity[], dining: DiningOption[] = []): DayPeriod => ({ label, activities, dining });
const day = (dayNumber: number, location: string, title: string, periods: DayPeriod[], transitNote?: string): ItineraryDay =>
  ({ dayNumber, location, title, periods, transitNote });

export const portugalTrip: ItineraryData = {
  summary: {
    destination: "Portugal",
    duration: "10 days",
    recommendedDates: "June",
    totalBudget: "$2,190–$3,130",
    highlights: ["Fado in Alfama", "Sintra's palaces", "A day on the Douro"],
    weather: "June is warm and dry: mid-70s °F in Lisbon and Porto, hotter up the Douro.",
    assumptions: [
      "Pena Palace tickets are for a set entry time, so confirm yours before taking the train.",
      "Many small restaurants take cash only.",
    ],
  },
  budget: {
    perPerson: true,
    total: "$2,190–$3,130",
    items: [
      { category: "Flights", range: "$650–$900", description: "Round trip, New York to Lisbon" },
      { category: "Stays", range: "$810–$1,080", description: "9 nights, sharing a double" },
      { category: "Food", range: "$450–$700" },
      { category: "Activities", range: "$180–$270", description: "Palaces, port tastings, the river cruise" },
      { category: "Getting around", range: "$100–$180", description: "Trains, trams and a few taxis" },
    ],
  },
  flights: {
    dates: { outbound: "2027-06-04", return: "2027-06-13" },
    options: [
      { description: "Nonstop overnight", airline: "TAP Air Portugal", route: "JFK → LIS", stops: "Nonstop", duration: "6h 45m", departureTime: "10:30 PM", price: "$780", badge: "best", url: "https://www.google.com/travel/flights?q=JFK%20to%20LIS" },
      { description: "One stop, cheaper", airline: "Iberia", route: "JFK → LIS", stops: "1 stop", duration: "10h 20m", departureTime: "6:15 PM", price: "$655", badge: "cheapest", url: "https://www.google.com/travel/flights?q=JFK%20to%20LIS%20one%20stop" },
    ],
  },
  accommodation: [
    { location: "Lisbon", nights: 4, options: [
      { name: "Memmo Alfama", type: "Hotel", area: "Alfama", pricePerNight: "$190–$240", url: "", isPrimary: true },
      { name: "The Independente", type: "Hotel", area: "Príncipe Real", pricePerNight: "$120–$160", url: "", isPrimary: false },
    ] },
    { location: "Porto", nights: 3, options: [
      { name: "Torel Avantgarde", type: "Hotel", area: "Centro", pricePerNight: "$180–$230", url: "", isPrimary: true },
    ] },
    { location: "Pinhão", nights: 2, options: [
      { name: "The Vintage House", type: "Hotel", area: "Douro Valley", pricePerNight: "$210–$280", url: "", isPrimary: true },
    ] },
  ],
  bookingChecklist: [
    { item: "Flights to Lisbon", leadTime: "2–3 months ahead", estimatedCost: "$650–$900 each", url: "https://www.google.com/travel/flights", priority: "high" },
    { item: "Pena Palace timed entry", leadTime: "2 weeks ahead", estimatedCost: "$22 each", url: "https://www.parquesdesintra.pt/en/", priority: "high" },
    { item: "Lisbon to Porto train", leadTime: "30–60 days ahead", estimatedCost: "$20–$40 each", url: "https://www.cp.pt/passageiros/en", priority: "medium" },
    { item: "Livraria Lello entry", leadTime: "A few days ahead", estimatedCost: "$11 each", url: "https://www.livrarialello.pt/en", priority: "low" },
    { item: "Douro river cruise", leadTime: "1–2 weeks ahead", estimatedCost: "$25–$40 each", url: "", priority: "medium" },
  ],
  days: [
    day(1, "Alfama, Lisbon", "Land and wander Alfama", [
      part("Morning", [act("Arrive at Lisbon airport", "Clear passport control and take the metro or a taxi into town.", undefined, "$2–$15", transit)]),
      part("Afternoon", [
        act("Alfama backstreets", "Drop your bags and get lost between the cathedral and the river.", "2 hours", "Free", { mapQuery: "Alfama, Lisbon" }),
        act("Miradouro de Santa Luzia", "Tiled terrace over the rooftops, best in low light.", "30 min", "Free"),
      ], [eat("Pastel de nata at Pastelaria Santo António", "$4–$8", "Warm custard tarts and a bica near the castle.")]),
      part("Evening", [], [eat("Ti-Natércia", "$20–$30", "Tiny home-style dining room."), or("Taberna Sal Grosso", "$25–$35", "Small plates near Santa Apolónia.")]),
    ]),
    day(2, "Belém, Lisbon", "Belém by the river", [
      part("Morning", [act("Jerónimos Monastery", "Go at opening to beat the queue. Closed on Mondays.", "1.5 hours", "$20", { bookingUrl: "https://www.museusemonumentos.pt/en" })], [eat("Pastéis de Belém", "$5–$8", "The original custard tarts.")]),
      part("Afternoon", [
        act("MAAT", "Contemporary art with a roof you can walk over.", "1.5 hours", "$12"),
        act("LX Factory", "Bookshops and studios in an old mill.", "1.5 hours", "Free"),
      ], [eat("Lunch at Time Out Market", "$15–$25", "Many of the city's kitchens under one roof.")]),
      part("Evening", [act("Fado at Tasca do Chico", "Amateur fado in a tiny bar. Arrive early for a seat.", "2 hours", "$10–$20", { mapQuery: "Tasca do Chico, Lisbon" })], [eat("O Velho Eurico", "$25–$35", "Modern take on a neighbourhood tavern.")]),
    ], "Tram 15E runs from Praça da Figueira to Belém in about 25 minutes."),
    day(3, "Sintra", "Day trip to Sintra's palaces", [
      part("Morning", [act("Pena Palace", "The painted palace on the hill. Take the first entry slot.", "2 hours", "$22", { bookingUrl: "https://www.parquesdesintra.pt/en/" })]),
      part("Afternoon", [act("Quinta da Regaleira", "Gardens, grottoes and the spiral well.", "2 hours", "$16")], [eat("Tascantiga", "$15–$25", "Small plates in the old town.")]),
      part("Evening", [act("Train back to Lisbon", "Leaves every 20–30 minutes.", "40 min", "$3", transit)], [eat("Cervejaria Ramiro", "$40–$60", "Garlic prawns and clams; expect a wait.", { coords: { lat: 38.7203, lng: -9.1356, placeName: "Cervejaria Ramiro Lisboa" } })]),
    ], "Train from Rossio station, about 40 minutes each way."),
    day(4, "Chiado, Lisbon", "Slow Lisbon and a viewpoint picnic", [
      part("Morning", [act("National Tile Museum", "Five centuries of azulejos in a convent.", "1.5 hours", "$9")]),
      part("Afternoon", [act("Chiado shops and Livraria Bertrand", "The oldest working bookshop in the world.", "2 hours", "Free")], [eat("Taberna da Rua das Flores", "$20–$30", "Chalkboard menu, no bookings.")]),
      part("Evening", [act("Sunset at Miradouro da Senhora do Monte", "Bring a bottle and something from the market.", "1 hour", "Free")], [eat("Prado", "$45–$60", "Seasonal Portuguese plates.")]),
    ]),
    day(5, "Porto", "North to Porto", [
      part("Morning", [act("Check out of Memmo Alfama", "Leave by 9 a.m. for the train.", undefined, undefined, transit), act("Train to Porto", "Alfa Pendular from Santa Apolónia.", "3 hours", "$20–$40", transit)]),
      part("Afternoon", [act("Ribeira riverfront", "Down the steps to the river and across the bridge's lower deck.", "2 hours", "Free")], [eat("Casa Guedes", "$10–$15", "Roast pork sandwiches with sheep's cheese.")]),
      part("Evening", [], [eat("Taberna dos Mercadores", "$25–$40", "Seven tables and very good fish."), or("Adega São Nicolau", "$20–$30", "Classic dishes near the river.")]),
    ], "Alfa Pendular train, about 3 hours."),
    day(6, "Porto", "Tiles, books and port", [
      part("Morning", [act("São Bento station", "Twenty thousand painted tiles in the entrance hall.", "20 min", "Free"), act("Livraria Lello", "Timed ticket comes off the price of a book.", "45 min", "$11", { bookingUrl: "https://www.livrarialello.pt/en" }), act("Clérigos Tower", "225 steps to the best view in town.", "45 min", "$9")]),
      part("Afternoon", [act("Port tasting in Vila Nova de Gaia", "Cellar tour and three pours at Graham's.", "1.5 hours", "$25–$35")], [eat("Mercado do Bolhão", "$10–$18", "Eat around the restored market.")]),
      part("Evening", [act("Sunset at Jardim do Morro", "Across the top deck of the bridge.", "1 hour", "Free")], [eat("Cantinho do Avillez", "$30–$45", "Relaxed cooking from a Lisbon star.")]),
    ]),
    day(7, "Foz do Douro, Porto", "The sea at Foz", [
      part("Morning", [act("Serralves", "Art Deco villa, museum and treetop walk.", "2.5 hours", "$22")]),
      part("Afternoon", [act("Walk the Foz seafront", "Lighthouse to the Pergola, with beaches between.", "2 hours", "Free")], [eat("Matosinhos fish grills", "$20–$30", "Sardines off the street grills.")]),
      part("Evening", [], [eat("Gazela", "$8–$12", "Tiny counter famous for its hot dogs.")]),
    ]),
    day(8, "Pinhão", "Up the Douro by train", [
      part("Morning", [act("Check out of Torel Avantgarde", "Leave your key by 8:30 a.m.", undefined, undefined, transit), act("Douro line train to Pinhão", "Sit on the right for the river.", "2.5 hours", "$12", transit)]),
      part("Afternoon", [act("Quinta do Bomfim tasting", "Terraces above the village and a flight of ports.", "1.5 hours", "$25–$35")], [eat("Veladouro", "$18–$28", "Grilled meat by the river.")]),
      part("Evening", [], [eat("Bomfim 1896", "$45–$65", "Wood-fired cooking at the estate.")]),
    ], "Sit on the right-hand side of the train for the river views."),
    day(9, "Pinhão", "A day on the river", [
      part("Morning", [act("Rabelo boat to Tua", "Two hours past the terraces on a traditional boat.", "2 hours", "$25–$40")]),
      part("Afternoon", [act("Casal de Loivos viewpoint", "The whole bend of the river below you.", "1 hour", "Free")], [eat("Picnic from the village shop", "$8–$12", "Cheese, chouriço and a cold white port.")]),
      part("Evening", [], [eat("Dinner at the hotel terrace", "$35–$50", "Last night by the water.")]),
    ]),
    day(10, "Porto", "Back to Porto and home", [
      part("Morning", [act("Train to Porto Campanhã", "Then metro line E to the airport.", "3 hours", "$14", transit)], [eat("Breakfast at the hotel", "Included", "Leave time for a last coffee.")]),
      part("Afternoon", [act("Flight home from Porto", "Be at the airport three hours ahead.", undefined, undefined, transit)]),
    ], "Train, then metro line E to the airport: allow 3.5 hours."),
  ],
  alternatives: [
    { title: "Swap a Porto day for Coimbra", description: "The old university library is halfway up the train line and makes an easy stop on day 5." },
    { title: "Add a surf lesson at Matosinhos", description: "Gentle beginner waves, fifteen minutes from the centre by metro." },
  ],
};

export const portugalPreferences: TripSheetPreferences = {
  dateFlexibility: "strict", startDate: "2027-06-04", endDate: "2027-06-13", travelers: "friends", groupSize: 4,
};
