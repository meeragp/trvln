// Distance between two places. On its own, with no imports, so pure modules can use it.

// placeName is what Google calls the place: a photo lookup later checks the
// stop against it without paying to ask again (stopPhotos.ts). Restaurants from
// the dining search carry it; map pins don't, as it would cost extra.
export type Coords = { lat: number; lng: number; placeId?: string; placeName?: string };

const toRad = (d: number) => (d * Math.PI) / 180;
export function distanceKm(a: Coords, b: Coords): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
