// The place of an event the trip is built around, when the traveler left the
// rest of the trip open: "suggest a trip before a wedding in La Paz".
//
// The event's place used to be read as the destination, so every option came
// back as the same trip around La Paz. It is kept apart instead: the free days
// can go anywhere that leads there in time, and the event's place is one more
// stop on the trip, last in its list of destinations.

const city = (place: string) => place.split(/[,(]/)[0].trim().toLowerCase();

/** `destination` with the event's place last, unless it is already in it. */
export function withEventPlace(destination: string[], eventPlace?: string | null): string[] {
  const place = eventPlace?.trim();
  if (!place || destination.length === 0) return destination;
  return destination.some(d => d.toLowerCase().includes(city(place))) ? destination : [...destination, place];
}

/** For the prompts that choose where the free days go. Empty without an event. */
export function eventPlaceRule(eventPlace?: string | null): string {
  const place = eventPlace?.trim();
  if (!place) return "";
  return `The traveler has an event in ${place} (their notes say what and when). That is a fixed stop, not the destination: they left open where the rest of the trip goes, and it does not have to be in the same country. Choose where the free days are spent, somewhere worth the trip in its own right that is easy to travel on from to ${place}, or back from if the free days come after the event.`;
}

/** Sorts what the notes reader found into the form's places and the event's
 *  place. With other places named, or an event somewhere the app would never
 *  pick by itself, the event's place is a destination like the rest. */
export function splitEventPlace(
  places: string[], event: unknown, neverPicked: (place: string) => boolean = () => false,
): { places: string[]; eventPlace: string | null } {
  const place = typeof event === "string" ? event.trim().slice(0, 100) : "";
  if (!place) return { places, eventPlace: null };
  const others = places.filter(p => city(p) !== city(place));
  if (others.length > 0 || neverPicked(place)) return { places: [...others, place], eventPlace: null };
  return { places: [], eventPlace: place };
}
