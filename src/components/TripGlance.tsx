import { Fragment } from "react";
import { Lock, Star } from "lucide-react";
import type { GlanceBase, GlanceDay, GlanceItem } from "@/lib/tripGlance";
import type { ItineraryData } from "@/types/itinerary";

interface Props {
  data: ItineraryData;
  days: GlanceDay[];
  bases: GlanceBase[];
  onOpenDay: (dayIdx: number) => void;
}

const Highlight = () => (
  <>
    <Star aria-hidden="true" className="mr-1 inline-block h-3.5 w-3.5 fill-marigold align-[-2px] text-foreground" strokeWidth={1.5} />
    <span className="sr-only">Trip highlight: </span>
  </>
);

// "A, B, then C"
const joiner = (i: number, count: number) => (i === 0 ? "" : i === count - 1 ? ", then " : ", ");

const line = (items: GlanceItem[]) => items.map((item, i) => (
  <Fragment key={item.key}>
    {joiner(i, items.length)}
    {item.moment ? <span className="text-foreground"><Highlight />{item.name}</span> : item.name}
  </Fragment>
));

/**
 * The trip as one line from its first day to its last: a stop where each stay
 * begins, and under it every day as its title and a sentence of what it
 * holds. The when, the where to eat and the pictures are the Days tab's.
 */
export function TripGlance({ data, days, bases, onOpenDay }: Props) {
  return (
    <div className="relative">
      {/* The route, behind its stops. */}
      <span aria-hidden="true" className="absolute bottom-3 left-[13px] top-3 border-l-[1.6px] border-dashed border-primary" />
      {bases.map((base, b) => (
        <div key={b} className={b > 0 ? "mt-7" : undefined}>
          {base.location && (
            <div className="relative mb-3 pl-11">
              <span aria-hidden="true" className="absolute left-[7px] top-2 h-3.5 w-3.5 rounded-full border-[1.6px] border-foreground bg-marigold ring-4 ring-card" />
              <p className="font-display text-2xl leading-tight text-foreground">{base.location}</p>
              <p className="text-xs text-muted-foreground">
                {base.nights} night{base.nights === 1 ? "" : "s"}
                {/* How you get here from the place before. */}
                {b > 0 && data.days[base.dayIdxs[0]].transitNote && ` · ${data.days[base.dayIdxs[0]].transitNote}`}
              </p>
            </div>
          )}
          <ol className="space-y-4">
            {base.dayIdxs.map(d => {
              const day = data.days[d];
              const { items, highlight } = days[d];
              return (
                <li key={d} className="group relative pl-11">
                  {/* The route ends at the last day. */}
                  {d === days.length - 1 && <span aria-hidden="true" className="absolute bottom-0 left-0 top-0 w-7 bg-card" />}
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-0 flex h-7 w-7 items-center justify-center rounded-full border border-foreground bg-card text-xs font-medium text-foreground ring-4 ring-card transition-colors group-hover:bg-foreground group-hover:text-background"
                  >
                    {day.dayNumber}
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
                  {items.length > 0 && <p className="text-sm leading-relaxed text-muted-foreground">{line(items)}</p>}
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </div>
  );
}
