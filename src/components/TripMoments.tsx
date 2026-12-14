import { MomentArt } from "@/components/MomentArt";
import { TripPhoto } from "@/components/TripPhoto";
import type { TripMoment } from "@/types/itinerary";

/**
 * The trip's signature moments as photos: the first two large, the rest in a
 * row beneath. Under each, its title and what it asks of the traveler — a fact
 * set next to the thing it buys, for the traveler to weigh.
 */
export function TripMoments({ moments }: { moments: TripMoment[] }) {
  const big = moments.slice(0, 2);
  const rest = moments.slice(2);
  const anyPhoto = moments.some(m => m.photo);
  const tile = (m: TripMoment, i: number, height: string, width: 800 | 1200) => (
    <figure key={i} className="space-y-2">
      <TripPhoto
        photo={m.photo}
        alt={m.title}
        width={width}
        className={`${height} w-full rounded-xl`}
        fallback={<MomentArt title={m.title} className={`${height} w-full rounded-xl`} />}
      />
      <figcaption className="space-y-0.5">
        <p className="text-sm font-medium leading-snug text-foreground">{m.title}</p>
        {m.effort && <p className="text-xs leading-snug text-muted-foreground">{m.effort}</p>}
      </figcaption>
    </figure>
  );
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        {big.map((m, i) => tile(m, i, "h-48 md:h-56", 1200))}
      </div>
      {rest.length > 0 && (
        <div className="grid gap-4 grid-cols-2 md:grid-cols-3">
          {rest.map((m, i) => tile(m, i + 2, "h-32 md:h-40", 800))}
        </div>
      )}
      {anyPhoto && <p className="text-[11px] text-muted-foreground">Photos from Google Maps</p>}
    </div>
  );
}
