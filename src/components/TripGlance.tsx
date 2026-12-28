import { useId, useState } from "react";
import { ChevronDown, Lock, Star } from "lucide-react";
import { cn } from "@/lib/utils";
import { dateRange } from "@/lib/tripDates";
import { beyondTitle, type GlanceBase, type GlanceDay } from "@/lib/tripGlance";
import type { ItineraryData } from "@/types/itinerary";

interface Props {
  data: ItineraryData;
  days: GlanceDay[];
  bases: GlanceBase[];
  /** Each day's date, on a trip with settled dates. */
  dates: (Date | undefined)[];
  onOpenDay: (dayIdx: number) => void;
}

// The route line, from a marker down to the next one.
const Route = () => (
  <span aria-hidden="true" className="absolute bottom-0 left-[27px] top-3 border-l-[1.6px] border-dashed border-primary" />
);

/**
 * The trip as one line from its first day to its last: a stop where each stay
 * begins, which opens to its days, a line each. The when, the where to eat and
 * the pictures are the Days tab's. A trip with one base just lists its days.
 */
export function TripGlance({ data, days, bases, dates, onOpenDay }: Props) {
  const id = useId();
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const folds = bases.some(b => b.location);
  const allOpen = bases.every((_, b) => open.has(b));
  const toggle = (b: number) => setOpen(prev => {
    const next = new Set(prev);
    if (!next.delete(b)) next.add(b);
    return next;
  });

  return (
    <div>
      <div className="mb-4 flex items-baseline justify-between gap-4">
        <h4 className="text-base font-bold text-foreground">Trip summary</h4>
        {folds && (
          <button
            type="button"
            onClick={() => setOpen(allOpen ? new Set() : new Set(bases.keys()))}
            className="-my-3 min-h-11 text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            {allOpen ? "Hide days" : "Show all days"}
          </button>
        )}
      </div>
      {bases.map((base, b) => {
        const lastBase = b === bases.length - 1;
        const shown = !base.location || open.has(b);
        const numbers = base.dayIdxs.map(d => data.days[d].dayNumber);
        const facts = [
          `${base.nights} night${base.nights === 1 ? "" : "s"}`,
          numbers.length > 1 ? `Days ${numbers[0]}–${numbers[numbers.length - 1]}` : `Day ${numbers[0]}`,
          dateRange(base.dayIdxs.map(d => dates[d])),
        ].filter(Boolean).map(f => f.replace(/ /g, "\u00a0")).join(" · ");
        // How you get here from the place before.
        const transit = b > 0 ? data.days[base.dayIdxs[0]].transitNote : undefined;
        return (
          <div key={b}>
            {base.location && (
              <div className={cn("relative pl-[4.5rem]", (!lastBase || shown) && "pb-6")}>
                {(!lastBase || shown) && <Route />}
                <span aria-hidden="true" className="absolute left-[21px] top-2 h-3.5 w-3.5 rounded-full border-[1.6px] border-foreground bg-marigold ring-4 ring-card" />
                <button
                  type="button"
                  onClick={() => toggle(b)}
                  aria-expanded={shown}
                  aria-controls={`${id}-${b}`}
                  className="group flex w-full items-center justify-between gap-4 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <span>
                    <span className="block font-display text-2xl leading-tight text-foreground">{base.location}</span>
                    <span className="block text-sm text-muted-foreground">{facts}</span>
                  </span>
                  <ChevronDown aria-hidden="true" className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:text-foreground motion-reduce:transition-none", shown && "rotate-180")} />
                </button>
                {transit && <p className="mt-1 pr-8 text-sm text-muted-foreground">{transit}</p>}
              </div>
            )}
            <ol id={`${id}-${b}`} hidden={!shown}>
              {base.dayIdxs.map((d, i) => {
                const day = data.days[d];
                const last = d === days.length - 1;
                const { items, highlight } = days[d];
                const more = beyondTitle(day.title, items);
                return (
                  <li key={d} className={cn("group relative pl-[4.5rem]", !last && (i === base.dayIdxs.length - 1 ? "pb-7" : "pb-4"))}>
                    {/* The route ends at the last day. */}
                    {!last && <Route />}
                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-0 flex h-7 w-14 items-center justify-center rounded-full border border-foreground bg-card text-xs font-medium text-foreground ring-4 ring-card transition-colors group-hover:bg-foreground group-hover:text-background"
                    >
                      Day {day.dayNumber}
                    </span>
                    <div className="flex min-h-7 flex-col sm:flex-row sm:items-baseline sm:gap-3">
                      <h5 className="pt-0.5 text-sm font-semibold leading-6 text-foreground sm:shrink-0">
                        {/* Laid over the whole day. */}
                        <button
                          type="button"
                          onClick={() => onOpenDay(d)}
                          aria-label={`Open day ${day.dayNumber}: ${day.title}`}
                          className="text-left underline-offset-2 after:absolute after:inset-0 after:rounded-lg group-hover:underline focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-primary"
                        >
                          {(highlight || items.some(i => i.moment)) && (
                            <>
                              <Star aria-hidden="true" className="mr-1 inline-block h-3.5 w-3.5 fill-marigold align-[-2px] text-foreground" strokeWidth={1.5} />
                              <span className="sr-only">Trip highlight: </span>
                            </>
                          )}
                          {day.title}
                        </button>
                        {day.locked && <Lock className="ml-1.5 inline-block h-3 w-3 text-muted-foreground" aria-label="Locked" />}
                      </h5>
                      {/* What else the day holds, where there is room for it. */}
                      <p className="hidden min-w-0 flex-1 truncate text-sm text-muted-foreground sm:block">
                        {more.map(i => i.name).join(" · ")}
                      </p>
                      {dates[d] && (
                        <p className="shrink-0 text-xs text-muted-foreground">
                          {dates[d]!.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}
                        </p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        );
      })}
    </div>
  );
}
