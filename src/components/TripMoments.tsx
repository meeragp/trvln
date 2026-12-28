import { MomentArt } from "@/components/MomentArt";
import { cn } from "@/lib/utils";
import { TripPhoto } from "@/components/TripPhoto";
import type { TripMoment } from "@/types/itinerary";

/**
 * The trip's signature moments as photos: the first two large, the rest in a
 * row beneath. Under each, its title and what it asks of the traveler — a fact
 * set next to the thing it buys, for the traveler to weigh. A moment with an
 * `onOpen` is a button that takes the traveler to where the trip plans it.
 */
export function TripMoments({ moments, onOpen }: { moments: TripMoment[]; onOpen?: (moment: TripMoment) => (() => void) | null }) {
  const anyPhoto = moments.some(m => m.photo);
  const tile = (m: TripMoment, i: number) => {
    const big = i < 2;
    // On a phone the first spans the row and the rest pair up beneath it; an
    // even number leaves one over, so the second spans too.
    const wide = i === 0 || (i === 1 && moments.length % 2 === 0);
    const height = cn(wide ? "h-48" : "h-32", big ? "sm:h-56" : "sm:h-40");
    const open = onOpen?.(m) ?? null;
    return (
      <div key={i} className={cn("group relative", wide && "col-span-2", big ? "sm:col-span-3" : "sm:col-span-2")}>
        <figure className="space-y-2">
          <TripPhoto
            photo={m.photo}
            alt={m.title}
            width={big ? 1200 : 800}
            className={`${height} w-full rounded-xl`}
            fallback={<MomentArt title={m.title} className={`${height} w-full rounded-xl`} />}
          />
          <figcaption className="space-y-0.5">
            <p className={`text-sm font-medium leading-snug text-foreground${open ? " underline-offset-2 group-hover:underline" : ""}`}>{m.title}</p>
            {(m.dayNumber !== undefined || m.effort) && (
              <p className="text-xs leading-snug text-muted-foreground">
                {m.dayNumber !== undefined && <span>Day {m.dayNumber}{m.effort && " · "}</span>}
                {m.effort && <span>{m.effort}</span>}
              </p>
            )}
          </figcaption>
        </figure>
        {/* Laid over the whole tile, under the photo credit's link. */}
        {open && (
          <button
            type="button"
            onClick={open}
            aria-label={`${m.title}: show it in the day plan`}
            className="absolute inset-0 z-10 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          />
        )}
      </div>
    );
  };
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-6">{moments.map(tile)}</div>
      {anyPhoto && <p className="text-[11px] text-muted-foreground">Photos from Google Maps</p>}
    </div>
  );
}
