import { Lock, Star } from "lucide-react";
import { cn } from "@/lib/utils";
import type { GlanceBase, GlanceDay } from "@/lib/tripGlance";
import type { ItineraryData } from "@/types/itinerary";

interface Props {
  data: ItineraryData;
  days: GlanceDay[];
  bases: GlanceBase[];
  onOpenDay: (dayIdx: number) => void;
}

const Highlight = ({ className = "mr-1 align-[-2px]" }: { className?: string }) => (
  <>
    <Star aria-hidden="true" className={cn("inline-block h-3.5 w-3.5 shrink-0 fill-marigold text-foreground", className)} strokeWidth={1.5} />
    <span className="sr-only">Trip highlight: </span>
  </>
);

/**
 * The trip as one line from its first day to its last: a stop where each stay
 * begins, and under it every day, labelled as one, with its title and its few
 * main things a line each. The when, the where to eat and the pictures are the Days tab's.
 */
export function TripGlance({ data, days, bases, onOpenDay }: Props) {
  return (
    <div className="relative">
      {/* The route, behind its stops. */}
      <span aria-hidden="true" className="absolute bottom-3 left-[27px] top-3 border-l-[1.6px] border-dashed border-primary" />
      {bases.map((base, b) => (
        <div key={b} className={b > 0 ? "mt-7" : undefined}>
          {base.location && (
            <div className="relative mb-3 pl-[4.5rem]">
              <span aria-hidden="true" className="absolute left-[21px] top-2 h-3.5 w-3.5 rounded-full border-[1.6px] border-foreground bg-marigold ring-4 ring-card" />
              <p className="font-display text-2xl leading-tight text-foreground">{base.location}</p>
              <p className="text-xs text-muted-foreground">
                {base.nights} night{base.nights === 1 ? "" : "s"}
                {/* How you get here from the place before. */}
                {b > 0 && data.days[base.dayIdxs[0]].transitNote && ` · ${data.days[base.dayIdxs[0]].transitNote}`}
              </p>
            </div>
          )}
          <ol className="space-y-5">
            {base.dayIdxs.map(d => {
              const day = data.days[d];
              const { items, highlight } = days[d];
              return (
                <li key={d} className="group relative pl-[4.5rem]">
                  {/* The route ends at the last day. */}
                  {d === days.length - 1 && <span aria-hidden="true" className="absolute bottom-0 left-0 top-0 w-14 bg-card" />}
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-0 flex h-7 w-14 items-center justify-center rounded-full border border-foreground bg-card text-xs font-medium text-foreground ring-4 ring-card transition-colors group-hover:bg-foreground group-hover:text-background"
                  >
                    Day {day.dayNumber}
                  </span>
                  <h5 className="pt-0.5 text-base font-semibold leading-snug text-foreground">
                    {/* Laid over the whole day. */}
                    <button
                      type="button"
                      onClick={() => onOpenDay(d)}
                      aria-label={`Open day ${day.dayNumber}: ${day.title}`}
                      className="text-left underline-offset-2 after:absolute after:inset-0 after:rounded-lg group-hover:underline focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-primary"
                    >
                      {highlight && <Highlight />}
                      {day.title}
                    </button>
                    {day.locked && <Lock className="ml-1.5 inline-block h-3 w-3 text-muted-foreground" aria-label="Locked" />}
                  </h5>
                  {items.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-sm leading-relaxed text-muted-foreground">
                      {items.map(item => (
                        <li key={item.key} className={cn("flex gap-2", item.moment && "text-foreground")}>
                          {/* The bullet; a highlight's is its star. */}
                          <span className="flex h-[1.625em] w-3.5 shrink-0 items-center justify-center">
                            {item.moment
                              ? <Highlight className="" />
                              : <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-muted-foreground/60" />}
                          </span>
                          <span>{item.name}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </div>
  );
}
