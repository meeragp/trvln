import type { AccommodationLocation, BookingItem } from "@/types/itinerary";

// The Bookings tab lists flights and places to stay in sections of their own,
// with their own prices and links. The booking checklist the model writes
// usually repeats both ("Flights to Lisbon", "Memmo Alfama, 3 nights"), so
// those rows are left out of the reservations list beneath them, which then
// holds only what the other sections don't: tickets, tours, tables, permits.

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const FLIGHT = /\b(flights?|airfares?)\b/i;
// Flying as the activity itself, not as the way there.
const FLIGHT_ACTIVITY = /flight-?seeing|scenic flight|helicopter|balloon|glider|zip-?line/i;
const STAY = /^(book\s+)?(your\s+)?(hotels?|accommodations?|lodging|stays?)\b/i;

const PRIORITY_ORDER: Record<BookingItem["priority"], number> = { high: 0, medium: 1, low: 2 };

export function reservationsToShow(
  checklist: BookingItem[],
  accommodation: AccommodationLocation[],
  flightsShown: boolean,
): BookingItem[] {
  const stayNames = accommodation
    .flatMap(loc => loc.options.map(o => fold(o.name.trim())))
    .filter(n => n.length >= 4);
  const showsStays = accommodation.length > 0;
  return checklist
    .filter(b => {
      const text = fold(b.item);
      if (flightsShown && FLIGHT.test(text) && !FLIGHT_ACTIVITY.test(text)) return false;
      if (showsStays && (STAY.test(text) || stayNames.some(n => text.includes(n)))) return false;
      return true;
    })
    .sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 3) - (PRIORITY_ORDER[b.priority] ?? 3));
}
