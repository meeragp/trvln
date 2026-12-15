import { useState, useCallback, useEffect, useMemo, lazy, Suspense, Fragment, type ReactNode } from "react";
import { ItineraryData } from "@/types/itinerary";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { functionHeaders } from "@/lib/supabase";
import { toast } from "@/hooks/use-toast";
import { LockedPanel } from "./LockedPanel";
import { TripMoments } from "./TripMoments";
import { TripPhoto } from "./TripPhoto";
import { DayArt } from "./DayArt";
import { dayPictureFor, momentsFor } from "@/lib/tripPictures";
import { adultsFor, buildStayLinks, isVacationRental, hotelPages, monthStart, perRoomFor, stayCardUrl, stayDates } from "@/lib/stayLinks";
import {
  activityNoteKey, diningNoteKey, organizeAssumptions, periodNoteKey,
  priceOnly, withoutDayLabel, withoutLogistics,
} from "@/lib/assumptions";
import {
  activityKey, diningKey, buildDayStops, describeLeg, mealComesFirst, periodTone, primaryDiningIdx,
  type DayStop,
} from "@/lib/dayRoute";
import {
  ExternalLink, Plane, Hotel, MapPin, Clock, DollarSign,
  Sunrise, Sun, Moon, Utensils, Calendar, ChevronRight, Info,
  Heart, Frown, MessageSquare, Loader2, Send, X, AlertCircle, Lock,
  Footprints, Navigation, Square
} from "lucide-react";

// Leaflet is ~150 kB and only needed once a day has something to pin.
const DayMap = lazy(() => import("./DayMap"));

type Tab = 'overview' | 'days' | 'bookings';

const TAG_COLORS: Record<string, string> = {
  transit: 'border border-border text-muted-foreground',
  cultural: 'border border-border text-muted-foreground',
  nature: 'bg-success-soft text-success',
  hiking: 'bg-success-soft text-success',
  beach: 'border border-border text-muted-foreground',
  food: 'bg-warning-soft text-warning',
  'photo-worthy': 'border border-border text-muted-foreground',
  walking: 'border border-border text-muted-foreground',
  adventure: 'bg-destructive-soft text-destructive',
  relaxation: 'border border-border text-muted-foreground',
  shopping: 'bg-warning-soft text-warning',
  nightlife: 'border border-border text-muted-foreground',
};

const PERIOD_ICONS = { Morning: Sunrise, Afternoon: Sun, Evening: Moon };
const MEAL_LABELS: Record<string, string> = { Morning: 'Breakfast', Afternoon: 'Lunch', Evening: 'Dinner' };

const stopDomId = (key: string) => `stop-${key}`;
const periodDomId = (dayIdx: number, periodIdx: number) => `day-${dayIdx}-period-${periodIdx}`;
// How far down the page's own sticky bars reach (set by the results page).
const stickyTop = (): number => {
  if (typeof document === 'undefined') return 0;
  const el = document.querySelector<HTMLElement>('[style*="--itinerary-sticky-top"]');
  return el ? parseFloat(getComputedStyle(el).getPropertyValue('--itinerary-sticky-top')) || 0 : 0;
};
// Read when scrolling rather than subscribed to: it only matters at that moment.
const scrollBehavior = (): ScrollBehavior =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';

// Citations render as their host, not their full URL: the point on the page is
// whether a claim came from the operator or from somebody's blog, and a wrapped
// 200-character URL buries exactly that.
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

const stripMarkdown = (text: string): string =>
  text
    .replace(/^[-•]\s*/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

type ActivityKey = string; // "d{dayIdx}-p{periodIdx}-a{actIdx}"

// A planning note shown on the part of the day, or the day, it is about.
// Shown on that day, so its "Day 3:" label is dropped.
function InlineNotes({ items }: { items?: string[] }) {
  if (!items || items.length === 0) return null;
  return (
    <div className="space-y-1.5">
      {items.map((text, i) => (
        <p key={i} className="flex gap-2 rounded-lg bg-warning-soft px-3 py-2 text-xs leading-relaxed text-warning">
          <Info className="w-3.5 h-3.5 shrink-0 mt-px" aria-hidden="true" />
          <span>{withoutDayLabel(text)}</span>
        </p>
      ))}
    </div>
  );
}

// A note about one stop, as the foot of that stop's card: part of the card
// rather than a box of its own, so it reads as a detail of the stop and not
// as a warning louder than the stop itself.
function StopNotes({ items, size }: { items?: string[]; size: 'card' | 'option' }) {
  if (!items || items.length === 0) return null;
  return (
    <div
      className={cn(
        "border-t border-warning/20 bg-warning-soft/50 space-y-1",
        size === 'card' ? "-mx-4 -mb-4 mt-3 rounded-b-2xl px-4 py-2.5" : "-mx-3 -mb-3 mt-2.5 rounded-b-xl px-3 py-2",
      )}
    >
      {items.map((text, i) => (
        <p key={i} className="flex gap-1.5 text-xs leading-relaxed text-warning">
          <Info className="w-3 h-3 shrink-0 mt-[3px]" aria-hidden="true" />
          <span>{withoutDayLabel(text)}</span>
        </p>
      ))}
    </div>
  );
}

interface FeedbackState {
  vote: 'up' | 'down' | null;
  comment: string;
  isSubmitting: boolean;
  updatedName?: string;
  updatedDescription?: string;
  // A swapped stop is a different place: its price and link replace the old
  // one's. updatedUrl is set whenever updatedName is, so the old place's site
  // or booking page is never shown under the new name.
  updatedPrice?: string;
  updatedUrl?: string;
}

/** Why locked parts are locked, for viewers who can't unlock them. */
export type LockedNote = { day: { title: string; body: string }; bookings: string };

interface Props {
  data: ItineraryData;
  rawItinerary?: string;
  tripPreferences?: {
    cities?: string[];
    atmosphere?: string[];
    interests?: string[];
    budgetAccommodation?: number;
    // Prefill the stay search links: the trip's own dates when it has them,
    // else example dates in its month.
    dateFlexibility?: string;
    flexibleDays?: number;
    targetMonth?: string;
    startDate?: Date | string;
    endDate?: Date | string;
    travelers?: string;
    groupSize?: number;
  };
  editButton?: React.ReactNode;
  editPanel?: React.ReactNode;
  /** Opens the unlock dialog. Present whenever this trip has locked content. */
  onUnlockRequest?: () => void;
  /** Overrides the locked panels' button text (e.g. on a shared trip, where
   *  the viewer can't unlock someone else's trip). */
  lockedLabel?: string;
  /** For viewers who can't unlock (a friend on a shared link): why the
   *  locked parts are locked, shown in place of the unlock button. */
  lockedNote?: LockedNote;
  /** Extra controls under each stop that has a stable id (a friend's reactions). */
  renderStopFooter?: (stop: { id: string; name: string }) => ReactNode;
  /** Hides the per-item feedback controls, which regenerate items — a shared
   *  trip is view-only. */
  readOnly?: boolean;
  /** Each hotel's own pages are being looked up; its links are searches until then. */
  stayPagesLoading?: boolean;
}

// "2027-02-01" → "Feb 1", read as a calendar date (not UTC midnight).
const shortDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

export function StructuredItinerary({ data, rawItinerary, tripPreferences, editButton, editPanel, onUnlockRequest, lockedLabel, lockedNote, renderStopFooter, readOnly, stayPagesLoading }: Props) {
  const [activeTab, setActiveTab] = useState<Tab>('overview');
  const [activeDayIdx, setActiveDayIdx] = useState(0);
  const [activeStopKey, setActiveStopKey] = useState<ActivityKey | null>(null);
  const [currentPeriodIdx, setCurrentPeriodIdx] = useState(0);
  const [feedbacks, setFeedbacks] = useState<Record<ActivityKey, FeedbackState>>({});
  const [openComment, setOpenComment] = useState<ActivityKey | null>(null);

  const activeDay = data.days[activeDayIdx];
  const activeDayPicture = activeDay ? dayPictureFor(data, activeDay) : null;
  const moments = momentsFor(data);

  // Assumptions about one stop or day are shown there; the rest, grouped,
  // on the overview.
  const notes = useMemo(() => organizeAssumptions(data), [data]);
  const assumptionGroups = notes.summary;

  // Stay search links carry each stop's own dates. A trip on fixed dates
  // uses them (± a few flexible days still centres on them). Any other trip
  // gets example dates in its month — the one picked, else the one the plan
  // recommends — because a link without dates lets the booking site pick its
  // own, which is usually next weekend rather than the trip.
  const hasFormDates = tripPreferences?.dateFlexibility === 'strict' && !!tripPreferences?.startDate;
  const recommendedDates = data.summary.recommendedDates;
  const { stayDatesByLocation, exampleDates } = useMemo(() => {
    if (hasFormDates) {
      return {
        stayDatesByLocation: stayDates(data.accommodation, tripPreferences?.startDate, tripPreferences?.endDate),
        exampleDates: !!tripPreferences?.flexibleDays,
      };
    }
    const start = (tripPreferences?.dateFlexibility === 'month' ? monthStart(tripPreferences?.targetMonth) : undefined)
      ?? monthStart(recommendedDates);
    return { stayDatesByLocation: stayDates(data.accommodation, start), exampleDates: !!start };
  }, [data.accommodation, hasFormDates, recommendedDates, tripPreferences?.dateFlexibility, tripPreferences?.targetMonth,
      tripPreferences?.startDate, tripPreferences?.endDate, tripPreferences?.flexibleDays]);
  const firstStay = stayDatesByLocation.find(Boolean);
  const lastStay = [...stayDatesByLocation].reverse().find(Boolean);
  const stayAdults = adultsFor(tripPreferences?.travelers, tripPreferences?.groupSize);
  const stayPerRoom = perRoomFor(tripPreferences?.travelers, tripPreferences?.groupSize);

  // Which part of the day is under the jump bar, for its selected state.
  useEffect(() => {
    if (activeTab !== 'days' || typeof IntersectionObserver === 'undefined') return;
    const sections = Array.from(document.querySelectorAll<HTMLElement>('section[data-period-idx]'));
    if (sections.length === 0) return;
    const observer = new IntersectionObserver(entries => {
      const top = entries
        .filter(e => e.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (top) setCurrentPeriodIdx(Number((top.target as HTMLElement).dataset.periodIdx));
    }, {
      rootMargin: `-${stickyTop() + 64}px 0px -55% 0px`,
    });
    sections.forEach(sec => observer.observe(sec));
    return () => observer.disconnect();
  }, [activeTab, activeDayIdx]);

  const getFeedback = (key: ActivityKey): FeedbackState =>
    feedbacks[key] ?? { vote: null, comment: '', isSubmitting: false };

  const setFeedback = (key: ActivityKey, patch: Partial<FeedbackState>) =>
    setFeedbacks(prev => {
      const existing = prev[key] ?? { vote: null, comment: '', isSubmitting: false };
      return { ...prev, [key]: { ...existing, ...patch } };
    });

  const handleVote = useCallback((key: ActivityKey, vote: 'up' | 'down') => {
    setFeedback(key, { vote });
    if (vote === 'up') {
      toast({ title: "Noted!", description: "We'll keep this recommendation." });
      if (openComment === key) setOpenComment(null);
    } else {
      setOpenComment(key);
    }
  }, [openComment]);

  const submitItemFeedback = useCallback(async (
    key: ActivityKey,
    itemContent: string,
    itemContext: string,
    itemType: 'structured-activity' | 'structured-dining',
    itemPrice?: string,
  ) => {
    const state = feedbacks[key] ?? { vote: null, comment: '', isSubmitting: false };
    setFeedback(key, { isSubmitting: true });

    try {
      const response = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/update-itinerary-item`,
        {
          method: "POST",
          headers: await functionHeaders(),
          body: JSON.stringify({
            itemContent,
            itemContext,
            itemType,
            ...(itemPrice ? { itemPrice } : {}),
            feedback: { vote: state.vote, comment: state.comment },
            fullItinerary: rawItinerary || JSON.stringify(data),
            tripPreferences: tripPreferences || {},
          }),
        }
      );

      if (!response.ok) throw new Error("Failed to update");

      const result = await response.json();
      setOpenComment(null);

      if (result.changed) {
        // Structured response: the new place's name, description, price and link
        let updatedName: string | undefined;
        let updatedDescription: string | undefined;
        let updatedPrice: string | undefined;
        let updatedUrl: string | undefined;
        if (result.replacement?.name) {
          updatedName = result.replacement.name;
          updatedDescription = result.replacement.description;
          updatedPrice = result.replacement.price;
          updatedUrl = result.replacement.url;
        } else {
          try {
            const parsed = JSON.parse(result.updatedContent);
            updatedName = parsed.name?.trim();
            updatedDescription = parsed.description?.trim();
          } catch {
            updatedDescription = stripMarkdown(result.updatedContent);
          }
        }
        setFeedback(key, { isSubmitting: false, updatedName, updatedDescription, updatedPrice, updatedUrl });
        toast({ title: "Updated!", description: "This recommendation has been refreshed." });
      } else {
        setFeedback(key, { isSubmitting: false });
        toast({ title: "Kept as is", description: result.reason || "No changes needed." });
      }
    } catch {
      setFeedback(key, { isSubmitting: false });
      toast({ title: "Couldn't update", description: "Please try again", variant: "destructive" });
    }
  }, [data, rawItinerary, tripPreferences, feedbacks]);

  const handleSubmitFeedback = useCallback((
    key: ActivityKey,
    dayIdx: number,
    periodIdx: number,
    actIdx: number
  ) => {
    const state = feedbacks[key] ?? { vote: null, comment: '', isSubmitting: false };
    const activity = data.days[dayIdx].periods[periodIdx].activities[actIdx];
    const day = data.days[dayIdx];
    const period = data.days[dayIdx].periods[periodIdx];
    const currentName = state.updatedName ?? activity.name;
    const currentDescription = state.updatedDescription ?? activity.description;
    const currentPrice = state.updatedName ? state.updatedPrice : activity.cost;
    return submitItemFeedback(
      key,
      `${currentName}: ${currentDescription}`,
      `Day ${day.dayNumber}: ${day.title} > ${period.label}`,
      'structured-activity',
      currentPrice,
    );
  }, [data, feedbacks, submitItemFeedback]);

  const handleSubmitDiningFeedback = useCallback((
    key: ActivityKey,
    dayIdx: number,
    periodIdx: number,
    dineIdx: number
  ) => {
    const state = feedbacks[key] ?? { vote: null, comment: '', isSubmitting: false };
    const dining = data.days[dayIdx].periods[periodIdx].dining?.[dineIdx];
    if (!dining) return;
    const day = data.days[dayIdx];
    const period = data.days[dayIdx].periods[periodIdx];
    const currentName = state.updatedName ?? dining.name;
    const currentDescription = state.updatedDescription ?? dining.description;
    const currentPrice = state.updatedName ? state.updatedPrice : dining.priceRange;
    return submitItemFeedback(
      key,
      `${currentName}: ${currentDescription}`,
      `Day ${day.dayNumber}: ${day.title} > ${period.label}`,
      'structured-dining',
      currentPrice,
    );
  }, [data, feedbacks, submitItemFeedback]);

  // ── Day route ──────────────────────────────────────────────────────────
  // Items swapped through the feedback flow keep their old coordinates, which
  // now belong to the place that was replaced; those stops lose their pin.
  const { replacedKeys, nameOverrides } = useMemo(() => {
    const replaced = new Set<string>();
    const names: Record<string, string> = {};
    for (const [key, fb] of Object.entries(feedbacks)) {
      if (fb.updatedName) {
        names[key] = fb.updatedName;
        replaced.add(key);
      }
    }
    return { replacedKeys: replaced, nameOverrides: names };
  }, [feedbacks]);

  const dayStops = useMemo(
    () => (activeDay && !activeDay.locked
      ? buildDayStops(activeDay, activeDayIdx, { replaced: replacedKeys, names: nameOverrides })
      : []),
    [activeDay, activeDayIdx, replacedKeys, nameOverrides],
  );
  const stopByKey = useMemo(() => new Map(dayStops.map(s => [s.key, s])), [dayStops]);
  const pinnedCount = dayStops.filter(s => s.coords).length;

  // A pin was tapped: show its card.
  const handleSelectStop = useCallback((key: string) => {
    setActiveStopKey(key);
    document.getElementById(stopDomId(key))?.scrollIntoView({ behavior: scrollBehavior(), block: 'center' });
  }, []);

  const jumpToPeriod = (periodIdx: number) => {
    setCurrentPeriodIdx(periodIdx);
    document.getElementById(periodDomId(activeDayIdx, periodIdx))
      ?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  };

  // The number on a card. Tapping it highlights the matching pin; a stop the
  // map could not place keeps its number (the sequence is still true) but is
  // drawn hollow and says why.
  const renderStopBadge = (stop: DayStop) => (
    <button
      type="button"
      onClick={() => setActiveStopKey(stop.key)}
      disabled={!stop.coords}
      title={stop.coords ? `Stop ${stop.number}: show on map` : `Stop ${stop.number}: not on the map`}
      aria-label={stop.coords ? `Stop ${stop.number}, show on map` : `Stop ${stop.number}, not on the map`}
      className={cn(
        "trv-stop-badge shrink-0 inline-flex items-center justify-center w-6 h-6 rounded-full text-[11px] font-semibold leading-none",
        stop.coords
          ? `trv-stop-badge--${periodTone(stop.periodLabel)}`
          : "border border-dashed border-input text-muted-foreground bg-transparent cursor-default",
      )}
    >
      {stop.number}
    </button>
  );

  // Between two consecutive stops: how far, and a hand-off to Google Maps for
  // the actual route. Straight-line distance, so it is labelled approximate.
  const renderLeg = (to: DayStop) => {
    const from = dayStops[to.number - 2];
    if (!from?.coords || !to.coords) return null;
    const leg = describeLeg(from.coords, to.coords);
    return (
      <div className="flex items-center gap-2 pl-[11px] -my-1 text-xs text-muted-foreground">
        <span aria-hidden="true" className="h-6 border-l-2 border-dotted border-primary/50 mr-2" />
        {leg.walkable
          ? <Footprints aria-hidden="true" className="w-3.5 h-3.5" />
          : <Navigation aria-hidden="true" className="w-3.5 h-3.5" />}
        <span>≈ {leg.label}</span>
        <span aria-hidden="true">·</span>
        <a
          href={leg.directionsUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-primary hover:underline"
          aria-label={`Directions from ${from.name} to ${to.name}`}
        >
          Directions
        </a>
      </div>
    );
  };

  const renderActivity = (dayIdx: number, periodIdx: number, actIdx: number) => {
    const activity = data.days[dayIdx].periods[periodIdx].activities[actIdx];
    const key = activityKey(dayIdx, periodIdx, actIdx);
    const stop = stopByKey.get(key);
    const fb = getFeedback(key);
    const isOpen = openComment === key;
    const displayName = fb.updatedName ?? activity.name;
    // A note on this stop says its booking or fee caveat once, at the foot
    // of the card; the description and price drop their copy of it.
    // ...unless the stop was swapped: those notes were about the old place.
    const stopNotes = fb.updatedName ? undefined : notes.byStop.get(activityNoteKey(dayIdx, periodIdx, actIdx));
    const description = fb.updatedDescription
      ? stripMarkdown(fb.updatedDescription)
      : stopNotes ? withoutLogistics(activity.description) : activity.description;
    // Once swapped, the card is the new place: its price and a link to find
    // it; the old place's cost and booking page no longer apply.
    const swapped = !!fb.updatedName;
    const cost = swapped
      ? fb.updatedPrice
      : activity.cost && stopNotes ? priceOnly(activity.cost) : activity.cost;
    const linkUrl = swapped ? fb.updatedUrl : activity.bookingUrl;
    const bookingUrl = swapped ? undefined : activity.bookingUrl;

    return (
      <div
        key={key}
        id={stopDomId(key)}
        className={cn(
          "group bg-card border rounded-2xl p-4 transition-all scroll-mt-24",
          activeStopKey === key && "ring-2 ring-primary/40",
          "border-border/60"
        )}
      >
        {/* Header row */}
        <div className="flex items-start justify-between gap-2 mb-2">
          <div className="flex items-start gap-2.5 min-w-0">
            {stop && renderStopBadge(stop)}
            <h4 className="font-semibold text-foreground leading-snug">{displayName}</h4>
          </div>
          <div className={cn(
            "flex items-center gap-1 shrink-0 transition-opacity",
            (fb.vote || isOpen) ? "opacity-100" : "opacity-0 group-hover:opacity-100"
          )}>
            {!readOnly && (<>
            {/* Heart: keep this */}
            <button
              onClick={() => handleVote(key, 'up')}
              className={cn(
                "p-1.5 rounded-lg transition-colors",
                fb.vote === 'up'
                  ? "text-destructive"
                  : "text-muted-foreground hover:text-destructive hover:bg-accent"
              )}
              title="Love this"
              aria-pressed={fb.vote === 'up'}
            >
              <Heart className={cn("w-3.5 h-3.5", fb.vote === 'up' && "fill-current")} />
            </button>
            {/* Frown: suggest a change */}
            <button
              onClick={() => handleVote(key, 'down')}
              className={cn(
                "p-1.5 rounded-lg transition-colors",
                fb.vote === 'down'
                  ? "text-destructive"
                  : "text-muted-foreground hover:text-destructive hover:bg-accent"
              )}
              title="Suggest change"
              aria-pressed={fb.vote === 'down'}
            >
              <Frown className="w-3.5 h-3.5" />
            </button>
            {/* Chat — open comment without voting */}
            <button
              onClick={() => setOpenComment(key)}
              className={cn(
                "p-1.5 rounded-lg transition-colors",
                isOpen && !fb.vote
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground hover:bg-accent"
              )}
              title="Request a change"
            >
              <MessageSquare className="w-3.5 h-3.5" />
            </button>
            </>)}
            {/* External link */}
            {linkUrl && (
              <a
                href={linkUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="p-1.5 rounded-lg bg-accent text-foreground hover:bg-muted transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        </div>

        <p className={cn(
          "text-sm leading-relaxed",
          fb.updatedDescription ? "text-foreground" : "text-muted-foreground"
        )}>
          {description}
          {fb.updatedDescription && (
            <span className="ml-1.5 text-[10px] bg-success-soft text-success px-1.5 py-0.5 rounded-full font-medium align-middle">
              updated
            </span>
          )}
        </p>

        {/* Meta row */}
        <div className="flex flex-wrap items-center gap-2 mt-2.5">
          {activity.duration && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground bg-muted/20 px-2 py-0.5 rounded-full">
              <Clock className="w-3 h-3" />
              {activity.duration}
            </span>
          )}
          {cost === 'Free' ? (
            <span className="text-xs text-success bg-success-soft px-2 py-0.5 rounded-full font-medium">Free</span>
          ) : cost ? (
            <span className="flex items-center gap-1 text-xs text-muted-foreground bg-muted/20 px-2 py-0.5 rounded-full">
              <DollarSign className="w-3 h-3" />
              {cost}
            </span>
          ) : null}
          {activity.tags?.map(tag => (
            <span
              key={tag}
              className={cn("text-xs px-2 py-0.5 rounded-full", TAG_COLORS[tag] || 'border border-border text-muted-foreground')}
            >
              {tag}
            </span>
          ))}
        </div>

        {bookingUrl && (
          <a
            href={bookingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline mt-2"
          >
            Book this <ExternalLink className="w-3 h-3" />
          </a>
        )}

        {renderStopFooter && activity.id && renderStopFooter({ id: activity.id, name: activity.name })}

        {/* Inline feedback comment box */}
        {isOpen && (
          <div className="mt-3 pt-3 border-t border-border/50 space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-foreground">What would you change?</p>
              <button
                onClick={() => setOpenComment(null)}
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <Textarea
              value={fb.comment}
              onChange={(e) => setFeedback(key, { comment: e.target.value })}
              placeholder="e.g. 'I'd prefer something more low-key' or 'Replace with a cooking class'"
              className="min-h-[72px] resize-none text-sm"
              disabled={fb.isSubmitting}
            />
            <div className="flex justify-end">
              <Button
                size="sm"
                onClick={() => handleSubmitFeedback(key, dayIdx, periodIdx, actIdx)}
                disabled={fb.isSubmitting}
              >
                {fb.isSubmitting ? (
                  <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Updating...</>
                ) : (
                  <><Send className="w-3.5 h-3.5 mr-1.5" />Submit</>
                )}
              </Button>
            </div>
          </div>
        )}

        <StopNotes items={stopNotes} size="card" />
      </div>
    );
  };

  const renderDiningOption = (dayIdx: number, periodIdx: number, i: number, stop: DayStop | undefined) => {
    const dining = data.days[dayIdx].periods[periodIdx].dining![i];
    const key = diningKey(dayIdx, periodIdx, i);
    const fb = getFeedback(key);
    const isOpen = openComment === key;
    const displayName = fb.updatedName ?? dining.name;
    // Notes on a swapped restaurant were about the old one.
    const stopNotes = fb.updatedName ? undefined : notes.byStop.get(diningNoteKey(dayIdx, periodIdx, i));
    const description = fb.updatedDescription
      ? stripMarkdown(fb.updatedDescription)
      : stopNotes ? withoutLogistics(dining.description) : dining.description;
    // Once swapped, the card is the new restaurant: its price and a link to
    // find it, never the old restaurant's.
    const swapped = !!fb.updatedName;
    const priceRange = swapped
      ? fb.updatedPrice
      : dining.priceRange && stopNotes ? priceOnly(dining.priceRange) : dining.priceRange;
    const linkUrl = swapped ? fb.updatedUrl : dining.url;
    return (
      <div
        key={key}
        className={cn(
          "group p-3 rounded-xl border transition-colors",
          stop?.key === key && activeStopKey === key && "ring-2 ring-primary/40",
          dining.isPrimary !== false ? "border-warning/30" : "border-border"
        )}
      >
        <div className="flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <p className="text-sm font-medium text-foreground">{displayName}</p>
              {dining.isPrimary !== false && (
                <span className="text-[10px] bg-warning-soft text-warning px-1.5 py-0.5 rounded-full font-medium">
                  Top pick
                </span>
              )}
              {fb.updatedDescription && (
                <span className="text-[10px] bg-success-soft text-success px-1.5 py-0.5 rounded-full font-medium">
                  updated
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-0.5 leading-snug">{description}</p>
            {priceRange && (
              <p className="text-xs text-warning font-medium mt-0.5">{priceRange}</p>
            )}
          </div>
          <div className={cn(
            "flex items-center gap-1 shrink-0 transition-opacity",
            (fb.vote || isOpen) ? "opacity-100" : "opacity-0 group-hover:opacity-100"
          )}>
            {!readOnly && (<>
            <button
              onClick={() => handleVote(key, 'up')}
              className={cn(
                "p-1.5 rounded-lg transition-colors",
                fb.vote === 'up'
                  ? "text-destructive"
                  : "text-muted-foreground hover:text-destructive hover:bg-accent"
              )}
              title="Love this"
              aria-pressed={fb.vote === 'up'}
            >
              <Heart className={cn("w-3.5 h-3.5", fb.vote === 'up' && "fill-current")} />
            </button>
            <button
              onClick={() => handleVote(key, 'down')}
              className={cn(
                "p-1.5 rounded-lg transition-colors",
                fb.vote === 'down'
                  ? "text-destructive"
                  : "text-muted-foreground hover:text-destructive hover:bg-accent"
              )}
              title="Suggest another"
              aria-pressed={fb.vote === 'down'}
            >
              <Frown className="w-3.5 h-3.5" />
            </button>
            {/* Chat — open comment without voting */}
            <button
              onClick={() => setOpenComment(key)}
              className={cn(
                "p-1.5 rounded-lg transition-colors",
                isOpen && !fb.vote
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground hover:bg-accent"
              )}
              title="Request a change"
            >
              <MessageSquare className="w-3.5 h-3.5" />
            </button>
            </>)}
            {linkUrl && (
              <a
                href={linkUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="p-1.5 rounded-lg bg-warning-soft text-warning hover:bg-warning-soft transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        </div>

        {renderStopFooter && dining.id && renderStopFooter({ id: dining.id, name: dining.name })}

        {isOpen && (
          <div className="mt-3 pt-3 border-t border-border/50 space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-foreground">What would you change?</p>
              <button
                onClick={() => setOpenComment(null)}
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <Textarea
              value={fb.comment}
              onChange={(e) => setFeedback(key, { comment: e.target.value })}
              placeholder="e.g. 'Somewhere more casual' or 'I'd prefer seafood'"
              className="min-h-[64px] resize-none text-sm"
              disabled={fb.isSubmitting}
            />
            <div className="flex justify-end">
              <Button
                size="sm"
                onClick={() => handleSubmitDiningFeedback(key, dayIdx, periodIdx, i)}
                disabled={fb.isSubmitting}
              >
                {fb.isSubmitting ? (
                  <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Updating...</>
                ) : (
                  <><Send className="w-3.5 h-3.5 mr-1.5" />Submit</>
                )}
              </Button>
            </div>
          </div>
        )}

        <StopNotes items={stopNotes} size="option" />
      </div>
    );
  };

  // A period's meal block: the primary pick is the stop, alternatives sit
  // under it as options.
  const renderDining = (dayIdx: number, periodIdx: number) => {
    const period = data.days[dayIdx].periods[periodIdx];
    if (!period.dining || period.dining.length === 0) return null;
    const stop = stopByKey.get(diningKey(dayIdx, periodIdx, primaryDiningIdx(period.dining)));
    return (
      <div id={stop ? stopDomId(stop.key) : undefined} className="scroll-mt-24">
        <div className="flex items-center gap-2.5 mb-2 px-1">
          {stop ? renderStopBadge(stop) : <Utensils className="w-3.5 h-3.5 text-warning" />}
          <span className="text-xs font-semibold text-foreground">{MEAL_LABELS[period.label] ?? 'Dining'}</span>
        </div>
        <div className="space-y-2">
          {period.dining.map((_, i) => renderDiningOption(dayIdx, periodIdx, i, stop))}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Tab navigation — underline style with edit action */}
      <div>
        <div className="flex items-end justify-between border-b border-border">
          <div className="flex gap-6 -mb-px">
            {(['overview', 'days', 'bookings'] as Tab[]).map(tab => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                className={cn(
                  "relative pb-3 text-sm font-semibold transition-colors",
                  activeTab === tab
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {tab === 'overview' ? 'Overview' : tab === 'days' ? `Days (${data.days.length})` : 'Bookings'}
                {activeTab === tab && (
                  <span className="absolute left-0 right-0 -bottom-px h-0.5 bg-primary rounded-full" />
                )}
              </button>
            ))}
          </div>
          {editButton && <div className="pb-2">{editButton}</div>}
        </div>
        {editPanel && <div className="mt-4">{editPanel}</div>}
      </div>

      {/* ── Overview ── */}
      {activeTab === 'overview' && (
        <div className="space-y-8">
          {/* Summary pills + destination */}
          <div className="bg-accent rounded-2xl p-5">
            <div className="flex flex-wrap gap-2 mb-4">
              <span className="flex items-center gap-1.5 text-sm text-foreground bg-background/70 border border-border/60 rounded-full px-3 py-1">
                <Clock className="w-3.5 h-3.5 text-muted-foreground" />
                {data.summary.duration}
              </span>
              <span className="flex items-center gap-1.5 text-sm text-foreground bg-background/70 border border-border/60 rounded-full px-3 py-1">
                <Calendar className="w-3.5 h-3.5 text-muted-foreground" />
                {data.summary.recommendedDates}
              </span>
              <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground bg-background/70 border border-border/60 rounded-full px-3 py-1">
                <DollarSign className="w-3.5 h-3.5 text-muted-foreground" />
                {data.summary.totalBudget}
              </span>
            </div>
            <h2 className="text-3xl text-foreground leading-tight mb-2">
              {data.summary.destination}
            </h2>
            {data.summary.bestTimeNote && (
              <p className="text-sm text-muted-foreground leading-relaxed">
                {data.summary.bestTimeNote}
              </p>
            )}
          </div>

          {/* Highlights: the trip's signature moments as photos once they
              have been looked up (lib/tripPictures.ts), a list until then */}
          {moments ? (
            <TripMoments moments={moments} />
          ) : (
            <div className="space-y-3">
              {data.summary.highlights.map((h, i) => (
                <div key={i} className="flex items-start gap-3">
                  <span className="text-foreground font-bold text-base mt-0.5 leading-none">+</span>
                  <p className="text-sm text-foreground leading-relaxed">{h}</p>
                </div>
              ))}
            </div>
          )}

          {/* Getting there / Flights */}
          {!data.flights.skip && data.flights.options.length > 0 && (
            <div>
              <h4 className="flex items-center gap-2 text-base font-bold text-foreground mb-1">
                <Plane className="w-4 h-4 text-foreground" />
                Getting there
              </h4>
              {data.flights.context && (
                <p className="text-sm text-muted-foreground mb-3">{data.flights.context}</p>
              )}
              <div className="space-y-2 mt-3">
                {data.flights.options.map((f, i) => {
                  const isStructured = !!f.airlineCode;
                  return (
                    <a
                      key={i}
                      href={f.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-start gap-3 p-4 border border-border rounded-xl hover:bg-muted/30 transition-colors group"
                    >
                      {isStructured ? (
                        <>
                          <div className="w-9 h-9 bg-muted/20 rounded-lg flex items-center justify-center shrink-0 text-xs font-bold text-foreground">
                            {f.airlineCode}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <p className="text-sm font-semibold text-foreground">
                                  {f.route}
                                  {f.viaCity && <span className="font-normal text-muted-foreground"> · via {f.viaCity}</span>}
                                </p>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                  {[f.airline, f.stops, f.duration, f.departureTime ? `departs ${f.departureTime}` : ''].filter(Boolean).join(' · ')}
                                </p>
                              </div>
                              <div className="flex flex-col items-end shrink-0 gap-1">
                                {f.badge && (
                                  <span className="text-[10px] bg-muted/20 text-muted-foreground px-2 py-0.5 rounded-full font-medium">
                                    {f.badge}
                                  </span>
                                )}
                                <span className="text-base font-bold text-foreground">{f.price}</span>
                              </div>
                            </div>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="flex-1">
                            <p className="text-sm font-medium text-foreground">{f.description}</p>
                            <p className="text-sm font-semibold text-foreground mt-0.5">{f.price}</p>
                          </div>
                          <ExternalLink className="w-4 h-4 text-muted-foreground group-hover:text-foreground transition-colors shrink-0 mt-0.5" />
                        </>
                      )}
                    </a>
                  );
                })}
              </div>
            </div>
          )}

          {/* Budget breakdown */}
          <div>
            <h4 className="flex items-center gap-2 text-base font-bold text-foreground mb-4">
              <DollarSign className="w-4 h-4 text-foreground" />
              Budget breakdown
            </h4>
            <div>
              {data.budget.items.map((item, i) => (
                <div key={i}>
                  {i > 0 && <div className="border-t border-border/40" />}
                  <div className="flex items-start justify-between py-3 gap-4">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-foreground">{item.category}</p>
                      {item.description && (
                        <p className="text-xs text-muted-foreground mt-0.5">{item.description}</p>
                      )}
                    </div>
                    <span className="text-sm font-semibold text-foreground whitespace-nowrap shrink-0">{item.range}</span>
                  </div>
                </div>
              ))}
              <div className="border-t border-foreground/15" />
              <div className="flex items-center justify-between pt-3">
                <span className="text-sm font-bold text-foreground">Total estimate</span>
                <span className="text-sm font-bold text-foreground">{data.budget.total}</span>
              </div>
            </div>
          </div>

          {/* Accommodation */}
          {data.accommodation.length > 0 && (
            <div>
              <h4 className="flex items-center gap-2 text-base font-bold text-foreground mb-4">
                <Hotel className="w-4 h-4 text-foreground" />
                Accommodation
              </h4>
              {exampleDates && firstStay && lastStay && (
                <p className="-mt-2 mb-4 text-xs text-muted-foreground">
                  Booking links open on example dates, {shortDate(firstStay.checkin)} – {shortDate(lastStay.checkout)}. Change them on the site to match your trip.
                </p>
              )}
              <div className="space-y-4">
                {data.accommodation.map((loc, i) => (
                  <div key={i}>
                    <div className="flex items-center gap-1.5 mb-2">
                      <MapPin className="w-3.5 h-3.5 text-muted-foreground" />
                      <span className="text-xs font-medium text-muted-foreground">
                        {loc.location} · {loc.nights} night{loc.nights !== 1 ? 's' : ''}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {loc.options.map((opt, j) => {
                        const rental = isVacationRental(opt);
                        const looked = !rental && !!hotelPages(opt).looked;
                        const finding = !rental && !looked && !!stayPagesLoading;
                        const links = buildStayLinks(opt, loc.location, { ...stayDatesByLocation[i], adults: stayAdults, perRoom: stayPerRoom }, { pending: finding });
                        const cardUrl = stayCardUrl(opt, links);
                        const cardBody = (
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <p className="text-sm font-medium text-foreground">{opt.name}</p>
                                {opt.isPrimary && (
                                  <span className="text-[10px] bg-foreground text-background px-1.5 py-0.5 rounded-full font-medium">
                                    Recommended
                                  </span>
                                )}
                                {opt.type && (
                                  <span className="text-[10px] text-muted-foreground bg-muted/20 px-1.5 py-0.5 rounded-full">
                                    {opt.type}
                                  </span>
                                )}
                              </div>
                              {opt.why && (
                                <p className="text-xs text-muted-foreground mt-1">{opt.why}</p>
                              )}
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-sm font-semibold text-foreground whitespace-nowrap">
                                {opt.pricePerNight}
                                <span className="text-xs font-normal text-muted-foreground">/night</span>
                              </span>
                              {cardUrl && (
                                <ExternalLink className="w-3.5 h-3.5 text-muted-foreground group-hover:text-foreground transition-colors" />
                              )}
                            </div>
                          </div>
                        );
                        // What the row says before its links: a rental searches its area;
                        // a hotel books where it is listed, says so where it is listed
                        // nowhere, and labels a fallback name search as a search.
                        const rowLabel = rental ? 'Search rentals here on'
                          : finding ? null
                          : !looked ? 'Search on'
                          : links.length > 0 ? 'Book on'
                          : 'Not listed on Booking.com or Expedia';
                        return (
                        <div
                          key={j}
                          className="rounded-xl border border-border overflow-hidden"
                        >
                        {cardUrl ? (
                          <a
                            href={cardUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block p-4 hover:bg-muted/30 transition-colors group"
                          >
                            {cardBody}
                          </a>
                        ) : (
                          <div className="p-4">{cardBody}</div>
                        )}
                        <div className="flex items-center gap-x-3 gap-y-1 flex-wrap px-4 py-2 border-t border-border bg-muted/10">
                          {rowLabel && (
                            <span className="text-[11px] text-muted-foreground">{rowLabel}</span>
                          )}
                          {links.map(link => (
                            <a
                              key={link.provider}
                              href={link.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[11px] font-medium text-foreground underline-offset-2 hover:underline"
                            >
                              {link.provider}
                            </a>
                          ))}
                          {finding && (
                            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground" role="status">
                              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                              Finding this hotel on Booking.com and Expedia…
                            </span>
                          )}
                        </div>
                        </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Alternatives */}
          {data.alternatives && data.alternatives.length > 0 && (
            <div>
              <h4 className="text-sm font-semibold text-foreground mb-3">Also consider</h4>
              <div className="space-y-2">
                {data.alternatives.map((alt, i) => {
                  const inner = (
                    <>
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-medium text-foreground">{alt.title}</p>
                        {alt.url && <ExternalLink className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />}
                      </div>
                      <p className="text-sm text-muted-foreground mt-0.5">{alt.description}</p>
                    </>
                  );
                  return alt.url ? (
                    <a
                      key={i}
                      href={alt.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block p-3.5 bg-muted/30 rounded-xl border border-border/40 hover:bg-muted/60 transition-colors"
                    >
                      {inner}
                    </a>
                  ) : (
                    <div key={i} className="p-3.5 bg-muted/30 rounded-xl border border-border/40">
                      {inner}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Assumptions: trip-wide ones grouped here; ones about a single
              stop or day sit on that day, linked from the foot of the card. */}
          {(assumptionGroups.length > 0 || notes.placedDays.length > 0) && (
            <div className="bg-warning-soft border border-warning/30 rounded-xl p-4 space-y-4">
              <div className="flex items-center gap-2">
                <Info className="w-3.5 h-3.5 text-warning" />
                <span className="text-xs font-semibold text-warning">Before you go</span>
              </div>
              {assumptionGroups.map(group => (
                <div key={group.id}>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-warning/80 mb-1.5">{group.label}</p>
                  <ul className="space-y-1.5">
                    {group.items.map((a, i) => (
                      <li key={i} className="flex gap-2 text-sm text-warning">
                        {group.id === 'check'
                          ? <Square className="w-3.5 h-3.5 shrink-0 mt-[3px]" aria-hidden="true" />
                          : <span aria-hidden="true">•</span>}
                        <span>{a}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {notes.placedDays.length > 0 && (
                <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-warning">
                  <span>{assumptionGroups.length > 0 ? 'More notes' : 'Notes'} are on the days they apply to:</span>
                  {notes.placedDays.map(d => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => {
                        setActiveTab('days');
                        setActiveDayIdx(d);
                        setActiveStopKey(null);
                        setCurrentPeriodIdx(0);
                      }}
                      className="font-semibold underline underline-offset-2 hover:no-underline"
                    >
                      Day {data.days[d].dayNumber}
                    </button>
                  ))}
                </p>
              )}
            </div>
          )}

          {/* What the research was grounded in. Collapsed by default — it is
              reference material, not part of the plan, but a traveler checking
              whether a ferry time is real should not have to take it on faith. */}
          {data.sources && data.sources.length > 0 && (() => {
            const total = data.sources.reduce((n, g) => n + g.citations.length, 0);
            return (
              <details className="group rounded-xl border border-border/40 bg-muted/20 p-4">
                <summary className="flex cursor-pointer items-center gap-2 list-none">
                  <Info className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                  <span className="text-xs font-semibold text-muted-foreground">Sources</span>
                  <span className="text-xs text-muted-foreground/70">
                    {total} link{total === 1 ? '' : 's'} behind this plan
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-muted-foreground ml-auto transition-transform group-open:rotate-90" />
                </summary>
                <div className="mt-3 space-y-3">
                  {data.sources.map(group => (
                    <div key={group.topic}>
                      <p className="text-xs font-medium text-foreground/80 mb-1.5">{group.topic}</p>
                      <div className="flex flex-wrap gap-1.5">
                        {group.citations.map((url, i) => (
                          <a
                            key={i}
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={url}
                            className="inline-flex items-center gap-1 rounded-lg border border-border/40 bg-background/60 px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors"
                          >
                            {hostOf(url)}
                            <ExternalLink className="w-3 h-3 shrink-0" />
                          </a>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            );
          })()}
        </div>
      )}

      {/* ── Days ── */}
      {activeTab === 'days' && (
        <div className="space-y-4">
          {/* Day strip: each day as its photo, title and what it asks */}
          <div className="flex gap-2.5 overflow-x-auto pb-1" style={{ scrollbarWidth: 'none' }}>
            {data.days.map((day, i) => {
              const picture = dayPictureFor(data, day);
              return (
                <button
                  key={i}
                  onClick={() => { setActiveDayIdx(i); setActiveStopKey(null); setCurrentPeriodIdx(0); }}
                  aria-pressed={activeDayIdx === i}
                  className={cn(
                    "flex w-36 shrink-0 flex-col overflow-hidden rounded-xl border bg-card text-left transition-colors",
                    activeDayIdx === i
                      ? "border-foreground ring-1 ring-foreground"
                      : "border-border hover:border-foreground"
                  )}
                >
                  <TripPhoto
                    photo={picture?.photo}
                    alt=""
                    width={400}
                    credit={false}
                    className="h-20 w-full"
                    fallback={<div aria-hidden="true"><DayArt travel={picture?.travel} title={day.title} location={day.location} className="h-20 w-full" /></div>}
                  />
                  <span className="flex flex-col gap-0.5 px-2.5 pb-2.5 pt-2">
                    <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                      Day {day.dayNumber}
                      {day.locked && <Lock className="h-3 w-3" aria-label="Locked" />}
                    </span>
                    <span className="text-[13px] font-medium leading-snug text-foreground line-clamp-2">{day.title}</span>
                    {picture?.effort && (
                      <span className="text-[11px] leading-snug text-muted-foreground line-clamp-2">{picture.effort}</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Day header card */}
          {activeDay && (
            <div className="bg-accent rounded-2xl p-4">
              <p className="text-xs text-muted-foregroundst mb-1">
                Day {activeDay.dayNumber}
              </p>
              <h3 className="text-lg font-display text-foreground">{activeDay.title}</h3>
              <div className="flex items-center gap-1.5 mt-1">
                <MapPin className="w-3.5 h-3.5 text-muted-foreground" />
                <span className="text-sm text-muted-foreground">{activeDay.location}</span>
              </div>
              {activeDay.overview && (
                <p className="text-sm text-muted-foreground leading-relaxed mt-2">
                  {activeDay.overview}
                </p>
              )}
              {activeDayPicture?.effort && (
                <p className="mt-2 text-sm font-medium text-foreground">{activeDayPicture.effort}</p>
              )}
              {activeDay.transitNote && (
                <div className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground font-medium">
                  <ChevronRight className="w-3.5 h-3.5" />
                  {activeDay.transitNote}
                </div>
              )}
              {notes.byDay.has(activeDayIdx) && (
                <div className="mt-3">
                  <InlineNotes items={notes.byDay.get(activeDayIdx)} />
                </div>
              )}
            </div>
          )}

          {/* Locked day: the header card above already teases title/location;
              the plan itself was never generated, so a blurred placeholder
              stands in for the period selector and activities. */}
          {activeDay?.locked && (onUnlockRequest || lockedNote) && (
            <LockedPanel onUnlock={onUnlockRequest} note={lockedNote?.day} rows={2} label={lockedLabel} />
          )}

          {/* This day's generation call failed — say so rather than showing an
              empty day the traveler can't explain. The rest of the trip is
              unaffected and still worth reading. */}
          {activeDay && !activeDay.locked && activeDay.periods.length === 0 && (
            <div className="flex items-start gap-3 rounded-2xl border border-border/60 bg-muted/20 p-4">
              <AlertCircle className="w-5 h-5 text-muted-foreground shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-foreground text-sm">
                  Day {activeDay.dayNumber} didn't come through
                </p>
                <p className="text-sm text-muted-foreground mt-0.5">
                  The rest of your trip is ready. Regenerate this itinerary to fill this day in.
                </p>
              </div>
            </div>
          )}

          {/* The day's route. Shown only once something on it could be
              placed: an itinerary from before the map, or a day of open
              time, shows the list alone rather than an empty map. */}
          {activeDay && !activeDay.locked && pinnedCount > 0 && (
            <div className="space-y-2">
              <Suspense fallback={<div className="h-64 sm:h-80 w-full rounded-2xl bg-muted/30" />}>
                <DayMap
                  key={activeDayIdx}
                  stops={dayStops}
                  activeKey={activeStopKey}
                  onSelect={handleSelectStop}
                  label={`Map of day ${activeDay.dayNumber}: ${pinnedCount} stops in visit order`}
                />
              </Suspense>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-xs text-muted-foreground">
                {activeDay.periods.map(period => (
                  <span key={period.label} className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className={cn("w-2.5 h-2.5 rounded-full", `trv-stop-badge--${periodTone(period.label)}`)} />
                    {period.label}
                  </span>
                ))}
                {pinnedCount < dayStops.length && (
                  <span>
                    {dayStops.length - pinnedCount} of {dayStops.length} stops aren't on the map
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Jump bar: the whole day is on one page, so morning, afternoon
              and evening are places to jump to, not tabs that hide the rest. */}
          {activeDay && activeDay.periods.length > 0 && (
            <nav
              aria-label="Jump to part of the day"
              className="sticky top-[var(--itinerary-sticky-top,0px)] z-10 py-2 bg-card border-b border-border/60 flex gap-1 min-[360px]:gap-2"
            >
              {activeDay.periods.map((period, i) => {
                const Icon = PERIOD_ICONS[period.label as keyof typeof PERIOD_ICONS] || Sun;
                return (
                  <button
                    key={i}
                    type="button"
                    onClick={() => jumpToPeriod(i)}
                    aria-current={currentPeriodIdx === i ? 'true' : undefined}
                    className={cn(
                      "flex-auto min-w-0 flex items-center justify-center gap-1.5 px-1.5 min-h-[44px] rounded-lg text-xs min-[360px]:text-[13px] sm:text-sm font-medium transition-all border",
                      currentPeriodIdx === i
                        ? "bg-foreground text-background border-foreground"
                        : "bg-muted/20 text-muted-foreground hover:bg-muted/40 hover:text-foreground border-transparent"
                    )}
                  >
                    {/* Icons only where there is room: three labels must fit a 320px phone. */}
                    <Icon aria-hidden="true" className="hidden sm:block w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{period.label}</span>
                  </button>
                );
              })}
            </nav>
          )}

          {/* The day, in visit order, one section per part of the day. */}
          {activeDay && activeDay.periods.map((period, periodIdx) => {
            const Icon = PERIOD_ICONS[period.label as keyof typeof PERIOD_ICONS] || Sun;
            const headingId = `${periodDomId(activeDayIdx, periodIdx)}-h`;
            const acts = period.activities.map((_, actIdx) => ({
              id: `a${actIdx}`,
              stop: stopByKey.get(activityKey(activeDayIdx, periodIdx, actIdx)),
              node: renderActivity(activeDayIdx, periodIdx, actIdx),
            }));
            const meal = period.dining?.length
              ? [{
                id: 'dining',
                stop: stopByKey.get(diningKey(activeDayIdx, periodIdx, primaryDiningIdx(period.dining))),
                node: renderDining(activeDayIdx, periodIdx),
              }]
              : [];
            const periodNotes = notes.byPeriod.get(periodNoteKey(activeDayIdx, periodIdx));
            const ordered = mealComesFirst(period.label) ? [...meal, ...acts] : [...acts, ...meal];
            return (
              <section
                key={periodIdx}
                id={periodDomId(activeDayIdx, periodIdx)}
                data-period-idx={periodIdx}
                aria-labelledby={headingId}
                className="scroll-mt-[calc(var(--itinerary-sticky-top,0px)+64px)] pt-3"
              >
                <div className="flex items-center gap-2 mb-3 pb-2 border-b border-foreground">
                  <Icon className="w-4 h-4 text-muted-foreground" />
                  <h4 id={headingId} className="font-semibold text-foreground">{period.label}</h4>
                </div>
                <div className="space-y-3">
                  <InlineNotes items={periodNotes} />
                  {ordered.map(({ id, stop, node }) => (
                    <Fragment key={id}>
                      {stop && renderLeg(stop)}
                      {node}
                    </Fragment>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* ── Bookings ── */}
      {activeTab === 'bookings' && (
        <div className="space-y-6">
          {data.bookingChecklist.length === 0 && !data.access && (
            <p className="text-sm text-muted-foreground text-center py-6">No booking items generated.</p>
          )}
          {([
            { key: 'high', label: 'Book first', dot: 'bg-destructive' },
            { key: 'medium', label: 'Book soon', dot: 'bg-marigold' },
            { key: 'low', label: 'Book anytime', dot: 'bg-success' },
          ] as const).map(({ key, label, dot }) => {
            const items = data.bookingChecklist.filter(b => b.priority === key);
            // Locked items were counted server-side but never shipped; render
            // sized placeholders under the group header instead.
            const lockedCount = data.access?.lockedBookingCounts?.[key] ?? 0;
            if (items.length === 0 && lockedCount === 0) return null;
            return (
              <div key={key}>
                <h4 className="text-xs font-semibold text-muted-foreground mb-2 px-1 flex items-center gap-1.5">
                  <span aria-hidden="true" className={cn("h-2 w-2 shrink-0", dot)} />
                  {label}
                </h4>
                <div className="space-y-2">
                  {items.map((item, i) => (
                    <div
                      key={i}
                      className="flex items-start gap-3 p-4 rounded-xl border border-border hover:bg-muted/30 transition-colors"
                    >
                      <div className="flex-1 min-w-0">
                        <span className="text-sm font-semibold text-foreground">{item.item}</span>
                        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground mt-1">
                          <span className="flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {item.leadTime}
                          </span>
                          <span className="flex items-center gap-1">
                            <DollarSign className="w-3 h-3" />
                            {item.estimatedCost}
                          </span>
                        </div>
                      </div>
                      {item.url && (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shrink-0 flex items-center gap-1 text-xs font-semibold px-3 py-1.5 rounded-lg bg-background border border-border text-foreground hover:bg-muted transition-colors"
                        >
                          Book <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  ))}
                  {lockedCount > 0 && (onUnlockRequest || lockedNote) && (
                    <LockedPanel
                      onUnlock={onUnlockRequest}
                      note={lockedNote && { body: lockedNote.bookings }}
                      rows={Math.max(lockedCount, 2)}
                      compact
                      label={lockedLabel}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
