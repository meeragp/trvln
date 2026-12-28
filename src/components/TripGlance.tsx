import { Lock, Route, Star } from "lucide-react";
import { DayArt } from "@/components/DayArt";
import { TripPhoto } from "@/components/TripPhoto";
import type { GlanceBase, GlanceDay } from "@/lib/tripGlance";
import { dayPictureFor } from "@/lib/tripPictures";
import type { ItineraryData, TripMoment } from "@/types/itinerary";

interface Props {
  data: ItineraryData;
  days: GlanceDay[];
  bases: GlanceBase[];
  /** Each day's date as shown ("Fri, Jun 4"), on trips with settled dates. */
  dates: (string | undefined)[];
  onOpenDay: (dayIdx: number) => void;
  onOpenMoment: (moment: TripMoment) => (() => void) | null;
}

// A star rather than a dot: the drawings that stand in for photos already
// carry a marigold dot.
const Mark = () => (
  <Star aria-hidden="true" className="mr-1.5 inline-block h-3.5 w-3.5 fill-marigold align-[-2px] text-foreground" strokeWidth={1.5} />
);

/**
 * The whole trip on one page: a row per day with its photo, title and what
 * happens in each part of it, under the place each night is spent. The trip's
 * highlights are marked where they happen, and lend their day their photo.
 * A row opens its day; a highlight opens its stop.
 */
export function TripGlance({ data, days, bases, dates, onOpenDay, onOpenMoment }: Props) {
  const highlightsOf = (g: GlanceDay) => [...g.wholeDay, ...g.parts.flatMap(p => p.items.flatMap(i => i.moment ?? []))];
  const pictured = (g: GlanceDay) => highlightsOf(g).find(m => m.photo);
  const photoOf = (g: GlanceDay) => pictured(g)?.photo ?? dayPictureFor(data, data.days[g.dayIdx])?.photo;
  const shown = days.flatMap(g => photoOf(g) ?? []);
  const credits = [...new Map(shown.flatMap(p => p.attributions).map(a => [a.displayName, a])).values()];

  const highlight = (m: TripMoment) => (
    <>
      <Mark />
      <button
        type="button"
        onClick={onOpenMoment(m) ?? undefined}
        aria-label={`${m.title}: show it in the day plan`}
        className="relative z-10 rounded text-left font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        {m.title}
      </button>
      {m.effort && <span className="text-xs text-muted-foreground"> ({m.effort})</span>}
    </>
  );

  const row = (g: GlanceDay, base?: string) => {
    const day = data.days[g.dayIdx];
    const picture = dayPictureFor(data, day);
    return (
      <li
        key={g.dayIdx}
        className="group relative grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-3 border-t border-border py-4 sm:grid-cols-[10rem_minmax(0,1fr)] sm:grid-rows-[auto_1fr] sm:gap-y-2"
      >
        <TripPhoto
          photo={photoOf(g)}
          alt={pictured(g)?.title ?? ""}
          width={400}
          credit={false}
          className="h-20 w-full rounded-xl sm:row-span-2 sm:h-28"
          fallback={
            <div aria-hidden="true" className="sm:row-span-2">
              <DayArt travel={picture?.travel} title={day.title} location={day.location} className="h-20 w-full rounded-xl sm:h-28" />
            </div>
          }
        />
        <div className="min-w-0 space-y-0.5">
          <p className="flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
            {[`Day ${day.dayNumber}`, dates[g.dayIdx], day.location !== base && day.location].filter(Boolean).join(" · ")}
            {day.locked && <Lock className="h-3 w-3" aria-label="Locked" />}
          </p>
          <h5 className="text-base font-semibold leading-snug text-foreground">
            {/* Laid over the whole row, under the highlights' own buttons. */}
            <button
              type="button"
              onClick={() => onOpenDay(g.dayIdx)}
              aria-label={`Open day ${day.dayNumber}: ${day.title}`}
              className="text-left underline-offset-2 after:absolute after:inset-0 after:rounded-xl group-hover:underline focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-primary"
            >
              {day.title}
            </button>
          </h5>
          {day.transitNote && (
            <p className="flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground">
              <Route className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{day.transitNote}</span>
            </p>
          )}
        </div>
        {(g.wholeDay.length > 0 || g.parts.length > 0) && (
          <div className="col-span-2 space-y-1 text-sm leading-relaxed sm:col-span-1 sm:col-start-2">
            {g.wholeDay.map((m, i) => <p key={i}>{highlight(m)}</p>)}
            {g.parts.length > 0 && (
              <dl className="space-y-1">
                {g.parts.map((part, i) => (
                  <div key={i} className="grid grid-cols-[5rem_minmax(0,1fr)] gap-x-2">
                    <dt className="text-muted-foreground">{part.label}</dt>
                    <dd className="text-foreground/80">
                      {part.items.map((item, j) => (
                        <span key={item.key}>
                          {j > 0 && " · "}
                          {item.moment ? highlight(item.moment) : item.name}
                        </span>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        )}
      </li>
    );
  };

  return (
    <div className="space-y-6">
      {bases.map((base, i) => (
        <div key={i}>
          {base.location && (
            <p className="pb-2 text-foreground">
              <span className="font-display text-xl">{base.location}</span>
              <span className="text-sm text-muted-foreground"> · {base.nights} night{base.nights === 1 ? "" : "s"}</span>
            </p>
          )}
          <ol className="border-b border-border">{base.dayIdxs.map(d => row(days[d], base.location))}</ol>
        </div>
      ))}
      {(shown.length > 0 || days.some(g => highlightsOf(g).length > 0)) && (
        <p className="flex flex-wrap gap-x-4 text-[11px] text-muted-foreground">
          {days.some(g => highlightsOf(g).length > 0) && <span><Mark />Trip highlight</span>}
          {shown.length > 0 && (
            <span>
              Photos from Google Maps{credits.length > 0 && " by "}
              {credits.map((c, i) => (
                <span key={c.displayName}>
                  {i > 0 && ", "}
                  {c.uri ? <a href={c.uri} target="_blank" rel="noopener noreferrer" className="hover:underline">{c.displayName}</a> : c.displayName}
                </span>
              ))}
            </span>
          )}
        </p>
      )}
    </div>
  );
}
