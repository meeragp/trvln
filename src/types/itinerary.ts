// A stop's position on the day map. Looked up server-side at generation (and
// after edits); absent on itineraries made before the map existed, on stops
// with no single place (a wander, a drive), and wherever the lookup failed —
// every consumer must treat it as optional.
export interface GeoPoint {
  lat: number;
  lng: number;
  placeId?: string;
  // What Google calls the place; absent on stops placed before it was kept.
  placeName?: string;
}

// Every stop (activity or dining option) carries a stable id once its trip
// has been shared for feedback, so reactions and revision diffs keep pointing
// at the same stop across versions and edits. Absent on trips never shared,
// so every consumer must treat it as optional. See src/lib/stopIds.ts.
export interface ItineraryActivity {
  id?: string;
  name: string;
  // The findable place this activity happens at, as the model wrote it for
  // the lookup. Absent when the activity has no single place.
  mapQuery?: string;
  coords?: GeoPoint;
  description: string;
  duration?: string;
  cost?: string;
  tags?: string[];
  bookingUrl?: string;
}

export interface DiningOption {
  id?: string;
  name: string;
  description: string;
  priceRange?: string;
  url?: string;
  isPrimary?: boolean;
  coords?: GeoPoint;
}

export interface DayPeriod {
  label: string; // "Morning" | "Afternoon" | "Evening"
  activities: ItineraryActivity[];
  dining?: DiningOption[] | null;
}

export interface ItineraryDay {
  dayNumber: number;
  title: string;
  location: string;
  transitNote?: string;
  // One or two sentences of connective tissue: why the day is shaped this way
  // and how its pieces fit together. Absent on days generated before the field
  // existed, so every consumer must treat it as optional.
  overview?: string;
  periods: DayPeriod[];
  // Days are generated in parallel, one model call per day. When one of those
  // calls fails the rest of the trip is still worth showing, so the day is kept
  // with its planned title and location but no periods, and flagged here so the
  // gap is explained rather than rendering as a blank day.
  generationFailed?: boolean;
  // Preview-tier generations never produce this day's prose: the server ships
  // only its planned title/location and this flag, and the UI renders a locked
  // placeholder. Cleared when the trip is unlocked and the day is generated.
  locked?: boolean;
}

export interface AccommodationOption {
  name: string;
  type?: string;
  // The neighborhood and town a stay sits in ("Alfama, Lisbon"). A vacation
  // rental names an area rather than a listing, so this is what its search
  // links look up. Absent on itineraries generated before rentals were offered.
  area?: string;
  pricePerNight: string;
  why?: string;
  url: string;
  isPrimary: boolean;
  // The hotel's own pages, looked up after generation (see
  // supabase/functions/_shared/stayPages.ts). Used only while `for` still
  // matches the name. Absent on rentals, on hotels the lookup could not place,
  // and on trips generated before the lookup existed.
  pages?: StayPages;
}

export interface StayPages {
  for: string;
  booking?: string;
  expedia?: string;
  website?: string;
}

export interface AccommodationLocation {
  location: string;
  nights: number;
  options: AccommodationOption[];
}

export interface FlightOption {
  description: string;
  price: string;
  url: string;
  airlineCode?: string;
  route?: string;
  viaCity?: string;
  airline?: string;
  stops?: string;
  duration?: string;
  departureTime?: string;
  badge?: string;
}

export interface BookingItem {
  item: string;
  leadTime: string;
  estimatedCost: string;
  url: string;
  priority: 'high' | 'medium' | 'low';
}

/** An "Also consider" idea: a change to the plan the traveler could make. */
export interface TripIdea {
  title: string;
  description: string;
  url?: string;
}

export interface ItineraryData {
  summary: {
    destination: string;
    duration: string;
    recommendedDates: string;
    totalBudget: string;
    highlights: string[];
    assumptions?: string[];
    bestTimeNote?: string;
    // What the weather is typically like on this trip's dates (or its
    // recommended dates), in one sentence, shown at the top of the overview.
    // Absent on trips generated before the field existed.
    weather?: string;
    vibeSummary?: string;
  };
  budget: {
    items: { category: string; range: string; description?: string }[];
    total: string;
    // True when every line and the total are what one traveler pays, shared
    // costs split evenly. Trips planned before this priced the whole party.
    perPerson?: boolean;
  };
  flights: {
    skip?: boolean;
    context?: string;
    options: FlightOption[];
    // Set when the options are live Google Flights fares: the dates they are
    // for, and whether those were picked (the cheapest in the traveler's
    // window) rather than the traveler's own. Absent on research-written ones.
    dates?: { outbound: string; return: string; picked?: boolean };
    searchedAt?: string;
  };
  accommodation: AccommodationLocation[];
  bookingChecklist: BookingItem[];
  days: ItineraryDay[];
  alternatives?: TripIdea[];
  // How many days edits have made the trip longer (or, below zero, shorter)
  // than it was planned. The traveler's own dates are shared by every option,
  // so a longer option's end date is worked out from this (lib/addedDays.ts).
  addedDays?: number;
  // What the live research was grounded in, grouped by the topic it answered.
  // Absent on itineraries generated before sources were returned, and on the
  // single-call fallback path, so every consumer must treat it as optional.
  sources?: ResearchSourceGroup[];
  // Photos and effort lines for the trip chooser, looked up after the trip is
  // on screen (lib/tripPictures.ts). Absent until then, and on trips saved
  // before they existed.
  pictures?: TripPictures;
  // A photo for each stop, by Google place id; null when the place has none
  // worth showing. Looked up a day at a time (lib/stopPhotos.ts).
  stopPhotos?: Record<string, PlacePhoto | null>;
  // Present only on preview-tier (un-entitled) generations. Locked booking
  // items are counted here, never shipped — the UI sizes its placeholder rows
  // from the counts.
  access?: ItineraryAccess;
}

export interface ItineraryAccess {
  tier: 'preview_primary' | 'preview_secondary';
  lockedDayCount: number;
  lockedBookingCounts: { high: number; medium: number; low: number };
}

export interface ResearchSourceGroup {
  topic: string;
  citations: string[];
}

// A Google Places photo, served through the place-photo function by its
// resource name. Each photo's authors are credited wherever it is shown.
export interface PlacePhoto {
  name: string;
  placeId: string;
  width?: number;
  height?: number;
  attributions: { displayName: string; uri?: string }[];
}

// One of the trip's signature moments: a highlight in a few words, what it
// asks of the traveler ("4:30am pickup · 4,300 m"), and a photo of where.
export interface TripMoment {
  title: string;
  effort?: string;
  photo?: PlacePhoto | null;
  // Where the trip plans it: the day, and the stop on that day as it was
  // named to the pictures lookup (an activity's map query or name, or a
  // meal's name). The overview links the moment there.
  dayNumber?: number;
  stop?: string;
}

export type TravelMode = 'flight' | 'drive' | 'train' | 'bus' | 'boat' | 'walk';

export interface DayPicture {
  dayNumber: number;
  // The day title this was made for. A day an edit retitled no longer matches
  // and is looked up again.
  for: string;
  effort?: string;
  photo?: PlacePhoto | null;
  // A day spent getting from one place to another.
  travel?: { from: string; to: string; mode: TravelMode } | null;
}

export interface TripPictures {
  // Which way of picking photos made these (see PICTURES_VERSION in
  // lib/tripPictures.ts); ones too old to show are looked up again.
  version?: number;
  // The highlights the moments were made from; an edit that changes them
  // makes the moments stale.
  forHighlights: string[];
  moments: TripMoment[];
  days: DayPicture[];
}
