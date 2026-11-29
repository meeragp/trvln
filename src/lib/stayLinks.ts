// Search links for a place to stay, across the sites people actually book on.
//
// The itinerary names one stay per option and links it once, but a traveler
// compares before booking, and hotels and vacation rentals live on different
// sites: Booking.com and Expedia for hotels, Airbnb and VRBO for whole
// apartments and houses. These are built here, in the client, rather than
// asked of the model: they are mechanical, they need the stay's own dates on a
// multi-stop trip, and building them here covers every itinerary already saved.

import type { AccommodationLocation, AccommodationOption } from "@/types/itinerary";
import { clampGroupSize } from "@/lib/party";

export type StayLink = { provider: string; url: string };

export type StaySearch = {
  checkin?: string; // YYYY-MM-DD
  checkout?: string; // YYYY-MM-DD
  adults?: number;
  /** Guests per room when a hotel search should be for one ordinary room
   *  rather than everyone at once. A rental is one place for everyone, so it
   *  always uses `adults`. */
  perRoom?: number;
};

// Matched against the option's type. A rental is booked by the place, not by a
// property name, so it searches the area rather than a listing.
// Whole words only: a "Guesthouse" is not a house and a "Homestay" is not a home.
const RENTAL_TYPE = /\b(apartment|rental|holiday let|house|home|villa|cabin|condo|chalet|cottage|flat|loft|bungalow|townhouse|airbnb|vrbo)s?\b/i;

export function isVacationRental(option: Pick<AccommodationOption, "type" | "name">): boolean {
  return RENTAL_TYPE.test(option.type ?? "") || /\b(airbnb|vrbo)\b/i.test(option.name);
}

// Who is travelling, as a guest count the booking sites prefill. A friends
// trip is all adults, so its head count is the count. Families are left out:
// the sites ask for adults and children separately, and a wrong split would
// hide places that fit them.
export function adultsFor(travelers: string | undefined, groupSize?: number): number | undefined {
  if (travelers === "solo") return 1;
  if (travelers === "couple") return 2;
  if (travelers === "friends") return clampGroupSize(groupSize);
  return undefined;
}

// A friends group in a hotel takes ordinary double rooms, booking as many as
// it needs, so hotel links search for one room for two rather than one room
// for everyone.
export function perRoomFor(travelers: string | undefined, groupSize?: number): number | undefined {
  if (travelers !== "friends") return undefined;
  return clampGroupSize(groupSize) > 2 ? 2 : undefined;
}

const isoDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function toDate(value: Date | string | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Each stop's own check-in and check-out: the trip's start date plus the
// nights of the stops before it. Dates are dropped when the stays run past the
// trip's end — the nights no longer describe the dates, and a wrong date
// prefilled is worse than none.
export function stayDates(
  accommodation: Pick<AccommodationLocation, "nights">[],
  startDate: Date | string | undefined,
  endDate?: Date | string | undefined,
): ({ checkin: string; checkout: string } | undefined)[] {
  const start = toDate(startDate);
  if (!start) return accommodation.map(() => undefined);
  const end = toDate(endDate);
  let offset = 0;
  return accommodation.map(loc => {
    const nights = Number.isFinite(loc.nights) && loc.nights > 0 ? Math.round(loc.nights) : 0;
    const checkin = new Date(start);
    checkin.setDate(start.getDate() + offset);
    const checkout = new Date(start);
    checkout.setDate(start.getDate() + offset + nights);
    offset += nights;
    if (nights === 0) return undefined;
    if (end && checkout.getTime() > end.getTime() + 24 * 60 * 60 * 1000) return undefined;
    return { checkin: isoDate(checkin), checkout: isoDate(checkout) };
  });
}

function withParams(base: string, params: Record<string, string | number | undefined>): string {
  const query = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join("&");
  return query ? `${base}${base.includes("?") ? "&" : "?"}${query}` : base;
}

const searchTerm = (...parts: (string | undefined)[]) => {
  const seen = new Set<string>();
  return parts
    .map(p => p?.trim())
    .filter((p): p is string => {
      if (!p) return false;
      const key = p.toLowerCase();
      // "Alfama, Lisbon" already says Lisbon; don't search "Alfama, Lisbon Lisbon".
      if ([...seen].some(s => s.includes(key))) return false;
      seen.add(key);
      return true;
    })
    .join(", ");
};

const booking = (term: string, s: StaySearch) =>
  withParams("https://www.booking.com/searchresults.html", {
    ss: term, checkin: s.checkin, checkout: s.checkout, group_adults: s.adults,
  });

const expedia = (term: string, s: StaySearch) =>
  withParams("https://www.expedia.com/Hotel-Search", {
    destination: term, startDate: s.checkin, endDate: s.checkout, adults: s.adults,
  });

const airbnb = (term: string, s: StaySearch) =>
  withParams(`https://www.airbnb.com/s/${encodeURIComponent(term)}/homes`, {
    checkin: s.checkin, checkout: s.checkout, adults: s.adults,
  });

const vrbo = (term: string, s: StaySearch) =>
  withParams("https://www.vrbo.com/search", {
    destination: term, startDate: s.checkin, endDate: s.checkout, adults: s.adults,
  });

// A hotel is searched by name on the hotel sites, plus the area on the rental
// sites so the traveler can see what a whole place nearby costs. A rental is
// searched by its area everywhere — Booking.com and Expedia list apartments
// too — with the rental sites first.
export function buildStayLinks(
  option: Pick<AccommodationOption, "name" | "type" | "area">,
  location: string,
  search: StaySearch = {},
): StayLink[] {
  const area = searchTerm(option.area, location);
  if (isVacationRental(option)) {
    // A rental sleeps everyone in one place
    return [
      { provider: "Airbnb", url: airbnb(area, search) },
      { provider: "VRBO", url: vrbo(area, search) },
      { provider: "Booking.com", url: booking(area, search) },
      { provider: "Expedia", url: expedia(area, search) },
    ];
  }
  // A hotel is searched for one ordinary room; a group books several
  const oneRoom: StaySearch = { ...search, adults: search.perRoom ?? search.adults };
  const property = searchTerm(option.name, location);
  return [
    { provider: "Booking.com", url: booking(property, oneRoom) },
    { provider: "Expedia", url: expedia(property, oneRoom) },
    { provider: "Airbnb", url: airbnb(area, search) },
    { provider: "VRBO", url: vrbo(area, search) },
  ];
}
