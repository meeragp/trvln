import { useState, useCallback, useEffect, useMemo, useRef, lazy, Suspense, Fragment, type ReactNode } from "react";
import type { ItineraryData, PlacePhoto, TripMoment } from "@/types/itinerary";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { functionHeaders } from "@/lib/supabase";
import { toast } from "@/hooks/use-toast";
import { LockedPanel } from "./LockedPanel";
import { reservationsToShow } from "@/lib/reservations";
import { TripMoments } from "./TripMoments";
import { TripGlance } from "./TripGlance";
import { glanceBases, glanceDays } from "@/lib/tripGlance";
import { MapBoundary } from "@/components/MapBoundary";
import { TripPhoto } from "./TripPhoto";
import { DayArt } from "./DayArt";
import { MomentArt } from "./MomentArt";
import { StopArt } from "./StopArt";
import { stopPhotoFor } from "@/lib/stopPhotos";
import { dayPictureFor, momentTarget, momentsFor } from "@/lib/tripPictures";
import { adultsFor, buildStayLinks, isVacationRental, hotelPages, monthStart, perRoomFor, stayCardUrl, stayDates, dayDates } from "@/lib/stayLinks";
import { splitStayPrice } from "@/lib/stayPrice";
import { partySize } from "@/lib/party";
import { budgetTotals, inDollars, totalLabel } from "@/lib/budgetTotals";
import {
  activityNoteKey, diningNoteKey, organizeAssumptions,
  priceOnly, splitSentences, withoutDayLabel, withoutLogistics,
} from "@/lib/assumptions";
import {
  activityKey, diningKey, buildDayStops, describeLeg, mainDiningIdx, periodTone,
  type DayStop,
} from "@/lib/dayRoute";
import { checkoutTime, daySpend, dayWalking, formatSpend } from "@/lib/dayFacts";
import { restaurantUrl, stopUrl } from "@/lib/stopLink";
import { hikeUrl, isAllTrailsUrl, isHike, isMapUrl, webUrl } from "@/lib/trailLink";
import {
  applicableMeta, daySections, descriptionFacts, organizeDayNotes, stopRole,
  type DayBanner, type HoursChip, type StopRole,
} from "@/lib/dayView";
import {
  ExternalLink, Sunrise, Sun, Moon, ChevronRight, Info,
  ArrowRight, Heart, Frown, MessageSquare, Loader2, Send, X, AlertCircle, Lock,
  Footprints, Navigation, Square, CloudSun
} from "lucide-react";

// Leaflet is ~150 kB and only needed once a day has something to pin.
const DayMap = lazy(() => import("./DayMap"));

type Tab = 'overview' | 'days' | 'bookings';

const PERIOD_ICONS = { Morning: Sunrise, Afternoon: Sun, Evening: Moon };
const MEAL_LABELS: Record<string, string> = { Morning: 'Breakfast', Afternoon: 'Lunch', Evening: 'Dinner' };

const MAP_OPEN_KEY = 'trvln:day-map-open';
const readMapOpen = (): boolean => {
  try { return typeof window === 'undefined' || window.localStorage.getItem(MAP_OPEN_KEY) !== '0'; } catch { return true; }
};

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

// The whole card is the link. It is drawn first and laid over the card, so
// anything placed after it with `relative` (votes, the comment box, the stop
// badge) sits above it and keeps its own clicks.
function CardLink({ href, label, className }: { href: string; label: string; className: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      className={cn("absolute inset-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary", className)}
    />
  );
}

// A planning note shown on the part of the day, or the day, it is about.
// Shown on that day, so its "Day 3:" label is dropped.
function InlineNotes({ items }: { items?: string[] }) {
  if (!items || items.length === 0) return null;
  return (
    <div className="space-y-1.5">
      {items.map((text, i) => (
        <p key={i} className="flex gap-2 rounded-lg bg-warning-soft px-3 py-2 text-sm leading-relaxed text-warning">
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
        size === 'card' ? "-mx-4 -mb-4 mt-3 rounded-b-2xl px-4 py-2.5" : "-mx-4 -mb-4 mt-3 rounded-b-xl px-4 py-2.5",
      )}
    >
      {items.map((text, i) => (
        <p key={i} className="flex gap-1.5 text-sm leading-relaxed text-warning">
          <Info className="w-3 h-3 shrink-0 mt-[3px]" aria-hidden="true" />
          <span>{withoutDayLabel(text)}</span>
        </p>
      ))}
    </div>
  );
}

// The day's warnings: one banner per kind of note, so the same caveat is
// never said twice on the day.
function DayBanners({ banners }: { banners: DayBanner[] }) {
  if (banners.length === 0) return null;
  return (
    <div className="space-y-1.5">
      {banners.map(b => (
        <div key={b.id} role="note" aria-label={b.label} className="rounded-lg bg-warning-soft px-3 py-2 text-sm leading-relaxed text-warning">
          <p className="flex items-center gap-2 font-medium">
            <Info className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            {b.label}
          </p>
          {b.items.length === 1 ? (
            <p className="pl-[22px]">{b.items[0]}</p>
          ) : (
            <ul className="pl-[22px] space-y-0.5">
              {b.items.map((t, i) => <li key={i}>{t}</li>)}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

const CHIP_STYLE: Record<HoursChip['status'], { glyph: string; className: string }> = {
  open: { glyph: '✓', className: 'bg-success-soft text-success' },
  changed: { glyph: '⚠', className: 'bg-warning-soft text-warning' },
  closed: { glyph: '✕', className: 'bg-destructive-soft text-destructive' },
};

// Whether a stop is open on the day, in a word; the sentence it was read
// from is its tooltip.
function HoursChipView({ chip }: { chip: HoursChip }) {
  const style = CHIP_STYLE[chip.status];
  return (
    <span
      title={chip.detail}
      className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium", style.className)}
    >
      <span aria-hidden="true">{style.glyph}</span>
      {chip.label}
      <span className="sr-only">: {chip.detail}</span>
    </span>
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
  // Every place this stop has already been, and what was asked each time, so
  // the next suggestion is new and still meets the earlier requests.
  rejectedNames?: string[];
  earlierRequests?: string[];
}

/** Why locked parts are locked, for viewers who can't unlock them. */
export type LockedNote = { day: { title: string; body: string }; bookings: string };

interface Props {
  data: ItineraryData;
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
  /** Called with the day on screen, so its stop photos can be looked up. */
  onDayShown?: (dayIdx: number) => void;
}

// "2027-02-01" → "Feb 1", read as a calendar date (not UTC midnight).
const shortDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

const dayCardDate = (d: Date) => d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const dayHeadingDate = (d: Date) => d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

const fullDate = (d: Date) => d.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

/** What a swap needs to know of the plan, with earlier swaps applied. */
const planOutline = (data: ItineraryData, swaps: Record<ActivityKey, FeedbackState>) => ({
  days: data.days.map((day, d) => ({
    dayNumber: day.dayNumber,
    title: day.title,
    location: day.location,
    transitNote: day.transitNote,
    periods: (day.periods ?? []).map((period, p) => ({
      label: period.label,
      activities: (period.activities ?? []).map((a, i) => ({ name: swaps[activityKey(d, p, i)]?.updatedName ?? a.name })),
      dining: (period.dining ?? []).map((o, i) => ({ name: swaps[diningKey(d, p, i)]?.updatedName ?? o.name })),
    })),
  })),
  alternatives: data.alternatives?.map(a => ({ title: a.title, description: a.description })),
});

export function StructuredItinerary({ data, tripPreferences, editButton, editPanel, onUnlockRequest, lockedLabel, lockedNote, renderStopFooter, readOnly, stayPagesLoading, onDayShown }: Props) {
  const [activeTab, setActiveTab] = useState<Tab>('overview');
  const [activeDayIdx, setActiveDayIdx] = useState(0);
  const [activeStopKey, setActiveStopKey] = useState<ActivityKey | null>(null);
  // The day map can be folded away; the choice holds across days and visits.
  const [mapOpen, setMapOpen] = useState(readMapOpen);
  const toggleMap = (open: boolean) => {
    setMapOpen(open);
    try { window.localStorage.setItem(MAP_OPEN_KEY, open ? '1' : '0'); } catch { /* private mode */ }
  };
  const [currentPeriodIdx, setCurrentPeriodIdx] = useState(0);
  const [feedbacks, setFeedbacks] = useState<Record<ActivityKey, FeedbackState>>({});
  const [openComment, setOpenComment] = useState<ActivityKey | null>(null);
  // Cards whose description is shown in full rather than its first line.
  const [expandedCards, setExpandedCards] = useState<Record<ActivityKey, boolean>>({});

  const activeDay = data.days[activeDayIdx];
  const moments = momentsFor(data);
  const activeDayPhoto = activeDay ? dayPictureFor(data, activeDay)?.photo : null;
  useEffect(() => {
    if (activeTab === 'days') onDayShown?.(activeDayIdx);
  }, [activeTab, activeDayIdx, onDayShown]);
  // Who took the day's small stop photos, which have no room for a credit.
  const stopPhotoCredits = [...new Set((activeDay?.periods ?? [])
    .flatMap(p => [...p.activities, ...(p.dining ?? [])])
    .flatMap(stop => stopPhotoFor(data, stop.coords)?.attributions.map(a => a.displayName) ?? []))];
  // The trip's highlights by the stop they happen at, so the day shows them
  // as the big moments they are.
  const momentByStop = useMemo(() => {
    const byStop = new Map<string, TripMoment>();
    for (const m of momentsFor(data) ?? []) {
      const key = momentTarget(data, m)?.stopKey;
      if (key && !byStop.has(key)) byStop.set(key, m);
    }
    return byStop;
  }, [data]);

  // A highlight was opened: show its day, and once that day is drawn, bring
  // its stop (or, for a highlight that is the whole day, the day) into view.
  const daysTopRef = useRef<HTMLDivElement>(null);
  const [pendingScroll, setPendingScroll] = useState<{ stopKey?: string; focusDay?: boolean } | null>(null);
  const openMoment = (moment: TripMoment): (() => void) | null => {
    const target = momentTarget(data, moment);
    if (!target) return null;
    return () => {
      setActiveTab('days');
      setActiveDayIdx(target.dayIdx);
      setActiveStopKey(target.stopKey ?? null);
      setCurrentPeriodIdx(0);
      setPendingScroll({ stopKey: target.stopKey });
    };
  };
  // On to the next day, from wherever the reader is in this one: back up to
  // the top of the days, with focus on the new day's title.
  const dayTitleRef = useRef<HTMLHeadingElement>(null);
  const nextDay = data.days[activeDayIdx + 1];
  const goToNextDay = () => {
    setActiveDayIdx(activeDayIdx + 1);
    setActiveStopKey(null);
    setCurrentPeriodIdx(0);
    setPendingScroll({ focusDay: true });
  };
  // Keep the chosen day's card in sight when the strip is wider than the page.
  const dayStripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = dayStripRef.current;
    const card = strip?.children[activeDayIdx];
    if (!strip || !card) return;
    const s = strip.getBoundingClientRect();
    const c = card.getBoundingClientRect();
    if (c.left >= s.left && c.right <= s.right) return;
    strip.scrollTo?.({ left: strip.scrollLeft + c.left - s.left - (s.width - c.width) / 2, behavior: scrollBehavior() });
  }, [activeTab, activeDayIdx]);
  useEffect(() => {
    if (!pendingScroll || activeTab !== 'days') return;
    setPendingScroll(null);
    if (pendingScroll.focusDay) dayTitleRef.current?.focus({ preventScroll: true });
    // A stop the day does not show (closed at that hour) has no card.
    const card = pendingScroll.stopKey ? document.getElementById(stopDomId(pendingScroll.stopKey)) : null;
    if (card) {
      card.scrollIntoView({ behavior: scrollBehavior(), block: 'center' });
    } else if (daysTopRef.current) {
      const top = daysTopRef.current.getBoundingClientRect().top + window.scrollY - stickyTop() - 16;
      window.scrollTo({ top: Math.max(0, top), behavior: scrollBehavior() });
    }
  }, [pendingScroll, activeTab, activeDayIdx]);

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
  const flightDates = data.flights?.dates;
  const { stayDatesByLocation, exampleDates } = useMemo(() => {
    if (hasFormDates) {
      return {
        stayDatesByLocation: stayDates(data.accommodation, tripPreferences?.startDate, tripPreferences?.endDate),
        exampleDates: !!tripPreferences?.flexibleDays,
      };
    }
    // The dates the live fares were found for come first, so the flights and
    // the stays are booked for the same days.
    const start = flightDates?.outbound
      ?? (tripPreferences?.dateFlexibility === 'month' ? monthStart(tripPreferences?.targetMonth) : undefined)
      ?? monthStart(recommendedDates);
    return { stayDatesByLocation: stayDates(data.accommodation, start), exampleDates: !!start };
  }, [data.accommodation, hasFormDates, recommendedDates, flightDates?.outbound, tripPreferences?.dateFlexibility, tripPreferences?.targetMonth,
      tripPreferences?.startDate, tripPreferences?.endDate, tripPreferences?.flexibleDays]);
  // A trip planned on exact dates shows each day's date. Flexible days (± a
  // few) mean the start isn't settled, so those trips keep day numbers only.
  const datesByDay = useMemo(
    () => hasFormDates && !tripPreferences?.flexibleDays
      ? dayDates(data.days, tripPreferences?.startDate, tripPreferences?.endDate)
      : data.days.map(() => undefined),
    [data.days, hasFormDates, tripPreferences?.flexibleDays, tripPreferences?.startDate, tripPreferences?.endDate],
  );
  const activeDayDate = datesByDay[activeDayIdx];
  // When a stop happens, for finding it a replacement: its day's date, or on
  // a trip without settled dates, the dates the plan was written for.
  const stopDate = useCallback((dayIdx: number): string | undefined => {
    const date = datesByDay[dayIdx];
    if (date) return fullDate(date);
    return recommendedDates ? `trip dates ${recommendedDates.slice(0, 150)}` : undefined;
  }, [datesByDay, recommendedDates]);
  const firstStay = stayDatesByLocation.find(Boolean);
  const lastStay = [...stayDatesByLocation].reverse().find(Boolean);
  const stayAdults = adultsFor(tripPreferences?.travelers, tripPreferences?.groupSize);
  const stayPerRoom = perRoomFor(tripPreferences?.travelers, tripPreferences?.groupSize);
  // Who the budget is for. A trip planned now prices every line per person,
  // with the party's total worked out beside the total; an older trip priced
  // the whole party, and its total is split to say each person's share.
  // Null when who is going was never said.
  const headCount = partySize(tripPreferences?.travelers, tripPreferences?.groupSize);
  const perPerson = !!data.budget.perPerson;
  const forWhom = headCount === null ? null : `for ${headCount} ${headCount === 1 ? 'person' : 'people'}`;
  const totals = budgetTotals(data.budget.total, perPerson, headCount);

  // Flights and stays have their own sections on the Bookings tab; the
  // checklist keeps only what they don't cover.
  const flightsShown = !!data.flights && !data.flights.skip && (data.flights.options?.length ?? 0) > 0;
  const reservations = useMemo(
    () => reservationsToShow(data.bookingChecklist ?? [], data.accommodation ?? [], flightsShown),
    [data.bookingChecklist, data.accommodation, flightsShown],
  );
  const lockedCounts = data.access?.lockedBookingCounts;
  const lockedReservations = lockedCounts ? lockedCounts.high + lockedCounts.medium + lockedCounts.low : 0;

  // Which part of the day is under the jump bar, for its selected state: the
  // last section whose top has passed the bar, or the last section once the
  // page can scroll no further (a short final section never reaches the bar).
  useEffect(() => {
    if (activeTab !== 'days' || typeof window === 'undefined') return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const sections = Array.from(document.querySelectorAll<HTMLElement>('section[data-period-idx]'));
      if (sections.length === 0) return;
      const line = stickyTop() + 72;
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      const passed = sections.filter(sec => sec.getBoundingClientRect().top <= line);
      const current = atBottom && window.scrollY > 0 ? sections[sections.length - 1] : passed[passed.length - 1] ?? sections[0];
      setCurrentPeriodIdx(Number(current.dataset.periodIdx));
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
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

  // Swaps still being looked up, by stop, so they can be cancelled.
  const pendingSwapsRef = useRef(new Map<ActivityKey, AbortController>());

  // Cancel stops a running swap and leaves the stop and the typed request as
  // they were; with nothing running it just closes the box.
  const cancelSwap = (key: ActivityKey) => {
    const pending = pendingSwapsRef.current.get(key);
    if (pending) pending.abort();
    else setOpenComment(null);
  };

  const submitItemFeedback = useCallback(async (
    key: ActivityKey,
    itemContent: string,
    itemContext: string,
    itemType: 'structured-activity' | 'structured-dining',
    currentName: string,
    itemDate?: string,
    itemPrice?: string,
  ) => {
    const state = feedbacks[key] ?? { vote: null, comment: '', isSubmitting: false };
    const controller = new AbortController();
    pendingSwapsRef.current.set(key, controller);
    setFeedback(key, { isSubmitting: true });

    try {
      const response = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/update-itinerary-item`,
        {
          method: "POST",
          headers: await functionHeaders(),
          signal: controller.signal,
          body: JSON.stringify({
            itemContent,
            itemContext,
            itemType,
            ...(itemPrice ? { itemPrice } : {}),
            ...(itemDate ? { itemDate } : {}),
            rejectedNames: [...(state.rejectedNames ?? []), currentName].slice(-30),
            earlierRequests: (state.earlierRequests ?? []).slice(-10),
            feedback: { vote: state.vote, comment: state.comment },
            fullItinerary: JSON.stringify(planOutline(data, feedbacks)),
            tripPreferences: tripPreferences || {},
          }),
        }
      );

      if (!response.ok) throw new Error("Failed to update");

      const result = await response.json();
      controller.signal.throwIfAborted();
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
        const request = state.comment.trim();
        setFeedback(key, {
          isSubmitting: false, updatedName, updatedDescription, updatedPrice, updatedUrl,
          rejectedNames: [...(state.rejectedNames ?? []), currentName],
          earlierRequests: request ? [...(state.earlierRequests ?? []), request] : state.earlierRequests,
          // The vote and note were about the place that just left.
          vote: null, comment: '',
        });
        toast({ title: "Updated!", description: "This recommendation has been refreshed." });
      } else {
        setFeedback(key, { isSubmitting: false });
        toast({ title: "Kept as is", description: result.reason || "No changes needed." });
      }
    } catch {
      setFeedback(key, { isSubmitting: false });
      if (controller.signal.aborted) {
        toast({ title: "Swap cancelled", description: "This stop is as it was" });
      } else {
        toast({ title: "Couldn't update", description: "Please try again", variant: "destructive" });
      }
    } finally {
      pendingSwapsRef.current.delete(key);
    }
  }, [data, tripPreferences, feedbacks]);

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
      currentName,
      stopDate(dayIdx),
      currentPrice,
    );
  }, [data, stopDate, feedbacks, submitItemFeedback]);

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
      currentName,
      stopDate(dayIdx),
      currentPrice,
    );
  }, [data, stopDate, feedbacks, submitItemFeedback]);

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

  // The day's calendar date ("Jan 1"), when the trip shows dates at all.
  const dayDateLabel = activeDayDate?.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  // Hours notes as a chip per stop, and the stops closed when planned.
  const dayNotes = useMemo(
    () => (activeDay && !activeDay.locked ? organizeDayNotes(activeDay, activeDayIdx, notes, { dateLabel: dayDateLabel }) : null),
    [activeDay, activeDayIdx, notes, dayDateLabel],
  );
  // Closed when they are planned for: not shown, numbered or pinned. A stop
  // swapped through feedback is a different place, and stays.
  const skipKeys = useMemo(
    () => new Set([...(dayNotes?.closed ?? [])].filter(k => !replacedKeys.has(k))),
    [dayNotes, replacedKeys],
  );
  const sections = useMemo(
    () => (activeDay && !activeDay.locked ? daySections(activeDay, activeDayIdx, skipKeys) : []),
    [activeDay, activeDayIdx, skipKeys],
  );
  // The overview's telling of the trip, leaving out and renaming the same
  // stops the days themselves do.
  const glance = useMemo(() => {
    const skip = new Set<string>();
    data.days.forEach((day, i) => {
      if (day.locked) return;
      const dateLabel = datesByDay[i]?.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      for (const key of organizeDayNotes(day, i, notes, { dateLabel }).closed) if (!replacedKeys.has(key)) skip.add(key);
    });
    return {
      days: glanceDays(data, { moments: momentsFor(data), skip, names: new Map(Object.entries(nameOverrides)) }),
      bases: glanceBases(data.days.length, data.accommodation),
    };
  }, [data, datesByDay, notes, replacedKeys, nameOverrides]);
  const openDay = (dayIdx: number) => {
    setActiveTab('days');
    setActiveDayIdx(dayIdx);
    setActiveStopKey(null);
    setCurrentPeriodIdx(0);
    setPendingScroll({});
  };
  const dayStops = useMemo(
    () => (activeDay && !activeDay.locked
      ? buildDayStops(activeDay, activeDayIdx, { replaced: replacedKeys, names: nameOverrides, skip: skipKeys })
      : []),
    [activeDay, activeDayIdx, replacedKeys, nameOverrides, skipKeys],
  );
  const stopByKey = useMemo(() => new Map(dayStops.map(s => [s.key, s])), [dayStops]);

  // The day's key facts, under its title in place of prose.
  const dayFacts = useMemo(() => {
    if (!activeDay || activeDay.locked || activeDay.periods.length === 0) return [];
    const facts: { label: string; value: string; hint?: string }[] = [];
    const checkout = checkoutTime(activeDay, activeDayIdx, skipKeys);
    if (checkout) facts.push({ label: 'Checkout', value: checkout });
    const spend = daySpend(activeDay, activeDayIdx, { skip: skipKeys, headCount });
    if (spend) {
      facts.push({
        label: 'Est. spend per person',
        value: formatSpend(spend),
        hint: `Activities, meals and local transport this day, not your stay or flights.${spend.uncounted ? ` ${spend.uncounted} stop${spend.uncounted === 1 ? ' has' : 's have'} no price to count.` : ''}`,
      });
    }
    const walking = dayWalking(dayStops);
    if (walking) facts.push({ label: 'Walking', value: `≈ ${walking.distance} · ${walking.minutes} min` });
    return facts;
  }, [activeDay, activeDayIdx, skipKeys, headCount, dayStops]);
  const pinnedCount = dayStops.filter(s => s.coords).length;

  const currentSectionIdx = sections.some(s => s.periodIdx === currentPeriodIdx) ? currentPeriodIdx : sections[0]?.periodIdx;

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
      onClick={() => { setActiveStopKey(stop.key); if (!mapOpen) toggleMap(true); }}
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
      <div className="flex items-center gap-2 pl-[11px] -my-1 text-sm text-muted-foreground">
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

  // ── Stop cards ─────────────────────────────────────────────────────────
  // Every stop, activity or meal, is the same card: its number (inside, top
  // left), a picture of what it is, a meal's name as a small label, the title,
  // one line of what to do, then one row of details — duration · cost · rating
  // · hours — with only the details that apply to this kind of stop. One of
  // the trip's highlights opens with its photo across the card; a checkout or
  // a flight is a slimmer card, so the places stand out from the errands.
  interface CardSpec {
    key: ActivityKey;
    stop?: DayStop;
    eyebrow?: string;
    /** An alternative to the meal's main pick. */
    option?: boolean;
    name: string;
    description: string;
    role: StopRole;
    tags?: string[];
    photo?: PlacePhoto | null;
    duration?: string;
    cost?: string;
    bookingUrl?: string;
    linkUrl: string;
    linkLabel: string;
    /** Notes about this stop (hours notes are its chip instead). */
    notes?: string[];
    /** The raw notes were there: their caveats come out of the prose. */
    hadNotes: boolean;
    chip?: HoursChip;
    footerId?: string;
    footerName: string;
    onSubmit: () => void;
    placeholder: string;
    downTitle: string;
  }

  const renderCard = (spec: CardSpec) => {
    const { key } = spec;
    const fb = getFeedback(key);
    const isOpen = openComment === key;
    const swapped = !!fb.updatedName;
    const displayName = fb.updatedName ?? spec.name;
    // A swapped stop is a different place, so no longer the highlight.
    const highlight = swapped || spec.option || spec.role !== 'place' ? undefined : momentByStop.get(key);
    const errand = !spec.option && spec.role !== 'place';
    const eyebrow = [spec.eyebrow, highlight && 'Trip highlight'].filter(Boolean).join(' · ');
    const prose = fb.updatedDescription
      ? stripMarkdown(fb.updatedDescription)
      : spec.hadNotes ? withoutLogistics(spec.description) : spec.description;
    const facts = descriptionFacts(prose);
    const [lead, ...rest] = splitSentences(facts.text);
    const more = rest.join(' ');
    const expanded = !!expandedCards[key];
    // Once swapped, the card is the new place: its price and a link to find
    // it; the old place's cost, booking page and hours no longer apply.
    const rawCost = swapped ? fb.updatedPrice : spec.cost && spec.hadNotes ? priceOnly(spec.cost) : spec.cost;
    const meta = applicableMeta(spec.role, spec.duration, rawCost ?? facts.price);
    const chip = swapped ? undefined : spec.chip;
    const bookingUrl = swapped ? undefined : spec.bookingUrl;
    const details: ReactNode[] = [
      meta.duration && <span key="duration">{meta.duration}</span>,
      meta.cost && <span key="cost">{meta.cost}</span>,
      facts.rating && (
        <span key="rating" title={facts.rating.count ? `${facts.rating.count} reviews` : undefined}>
          <span aria-hidden="true">★ </span>{facts.rating.value}
          <span className="sr-only"> out of 5 stars</span>
          {facts.rating.count && <span className="text-muted-foreground/80"> ({facts.rating.count})</span>}
        </span>
      ),
      chip ? <HoursChipView key="hours" chip={chip} />
        : facts.hoursRange && <span key="hours">{facts.hoursRange}</span>,
      bookingUrl && <span key="book" className="font-medium text-primary group-hover:underline">Book</span>,
    ].filter(Boolean);

    return (
      <div
        key={key}
        id={spec.stop ? stopDomId(key) : undefined}
        className={cn(
          "group relative bg-card border transition-all scroll-mt-24 hover:bg-muted/30",
          spec.option ? "rounded-xl p-3 border-transparent bg-muted/20"
            : errand ? "rounded-2xl px-4 py-3 border-dashed border-border bg-transparent"
            : "rounded-2xl p-4 border-border/60",
          activeStopKey === key && "ring-2 ring-primary/40",
        )}
      >
        <CardLink href={spec.linkUrl} label={spec.linkLabel} className={spec.option ? "rounded-xl" : "rounded-2xl"} />
        {/* Clicks on the photo fall through to the card's link; its credit
            keeps its own. */}
        {highlight && (
          <div className="pointer-events-none relative -mx-4 -mt-4 mb-4 [&_a]:pointer-events-auto">
            <TripPhoto
              photo={highlight.photo ?? spec.photo}
              alt={highlight.title}
              width={1200}
              className="h-44 w-full rounded-t-2xl sm:h-56"
              fallback={<MomentArt title={highlight.title} className="h-44 w-full rounded-t-2xl sm:h-56" />}
            />
          </div>
        )}
        <div className="flex items-start gap-3 sm:gap-4">
          {highlight || spec.option ? (
            spec.stop && <span className="relative mt-0.5">{renderStopBadge(spec.stop)}</span>
          ) : (
            <div className={cn("pointer-events-none relative shrink-0", errand && "flex items-center gap-3")}>
              {spec.stop && (
                <span className={cn(
                  "pointer-events-auto flex rounded-full",
                  !errand && "absolute -left-2 -top-2 z-10 bg-card ring-2 ring-card",
                )}>
                  {renderStopBadge(spec.stop)}
                </span>
              )}
              <StopArt
                name={displayName}
                tags={swapped ? undefined : spec.tags}
                role={spec.role}
                meal={spec.eyebrow}
                photo={swapped ? null : spec.photo}
              />
            </div>
          )}
          <div className="flex-1 min-w-0">
            {eyebrow && <p className="text-xs font-medium text-muted-foreground mb-0.5">{eyebrow}</p>}
            <div className="flex items-start justify-between gap-2">
              <h4 className={cn(
                "text-foreground leading-snug",
                highlight ? "font-display text-2xl" : "font-semibold",
                spec.option && "text-sm",
              )}>
                {spec.option && <span className="font-normal text-muted-foreground">Or </span>}
                {displayName}
                {/* A word joiner keeps the link mark with the last word rather than wrapping alone. */}
                <span aria-hidden="true" className="whitespace-nowrap">{'\u2060'}
                  <ExternalLink className="inline-block ml-1.5 w-3.5 h-3.5 align-[-2px] text-muted-foreground group-hover:text-foreground transition-colors" />
                </span>
              </h4>
              <div className={cn(
                "relative flex items-center gap-1 shrink-0 -mt-1 -mr-1 transition-opacity",
                (fb.vote || isOpen) ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
              )}>
                {!readOnly && (<>
                  <button
                    onClick={() => handleVote(key, 'up')}
                    className={cn("p-1.5 rounded-lg transition-colors",
                      fb.vote === 'up' ? "text-destructive" : "text-muted-foreground hover:text-destructive hover:bg-accent")}
                    title="Love this"
                    aria-pressed={fb.vote === 'up'}
                  >
                    <Heart className={cn("w-3.5 h-3.5", fb.vote === 'up' && "fill-current")} />
                  </button>
                  <button
                    onClick={() => handleVote(key, 'down')}
                    className={cn("p-1.5 rounded-lg transition-colors",
                      fb.vote === 'down' ? "text-destructive" : "text-muted-foreground hover:text-destructive hover:bg-accent")}
                    title={spec.downTitle}
                    aria-pressed={fb.vote === 'down'}
                  >
                    <Frown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => setOpenComment(key)}
                    className={cn("p-1.5 rounded-lg transition-colors",
                      isOpen && !fb.vote ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground hover:bg-accent")}
                    title="Request a change"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                  </button>
                </>)}
              </div>
            </div>

            {lead && (
              <p className={cn("mt-1 text-sm leading-relaxed", fb.updatedDescription ? "text-foreground" : "text-muted-foreground")}>
                {lead}
                {expanded && more && <> {more}</>}
                {fb.updatedDescription && (
                  <span className="ml-1.5 text-[10px] bg-success-soft text-success px-1.5 py-0.5 rounded-full font-medium align-middle">
                    updated
                  </span>
                )}
                {more && (
                  <button
                    type="button"
                    onClick={() => setExpandedCards(prev => ({ ...prev, [key]: !expanded }))}
                    aria-expanded={expanded}
                    className="relative ml-1.5 text-xs font-medium text-primary hover:underline"
                  >
                    {expanded ? 'Less' : 'More'}
                  </button>
                )}
              </p>
            )}

            {details.length > 0 && (
              <p className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted-foreground">
                {details.map((d, i) => (
                  <Fragment key={i}>
                    {i > 0 && <span aria-hidden="true">·</span>}
                    {d}
                  </Fragment>
                ))}
              </p>
            )}
          </div>
        </div>

        {renderStopFooter && spec.footerId && (
          <div className="relative">{renderStopFooter({ id: spec.footerId, name: spec.footerName })}</div>
        )}

        {isOpen && (
          <div className="relative mt-3 pt-3 border-t border-border/50 space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-foreground">What would you change?</p>
              <button onClick={() => setOpenComment(null)} className="text-muted-foreground hover:text-foreground">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <Textarea
              value={fb.comment}
              onChange={(e) => setFeedback(key, { comment: e.target.value })}
              placeholder={spec.placeholder}
              className="min-h-[72px] resize-none text-sm"
              disabled={fb.isSubmitting}
            />
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => cancelSwap(key)}>Cancel</Button>
              <Button size="sm" onClick={spec.onSubmit} disabled={fb.isSubmitting}>
                {fb.isSubmitting ? (
                  <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Finding a match…</>
                ) : (
                  <><Send className="w-3.5 h-3.5 mr-1.5" />Submit</>
                )}
              </Button>
            </div>
          </div>
        )}

        {/* The box was closed, or another stop's opened, mid-swap. */}
        {!isOpen && fb.isSubmitting && (
          <div className="relative mt-3 flex items-center justify-end gap-2 border-t border-border/50 pt-3 text-sm text-muted-foreground">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />Finding a match…
            <Button variant="outline" size="sm" onClick={() => cancelSwap(key)}>Cancel</Button>
          </div>
        )}

        {/* Notes on a swapped stop were about the old place. */}
        {!swapped && <StopNotes items={spec.notes} size={spec.option ? 'option' : 'card'} />}
      </div>
    );
  };

  const renderActivity = (dayIdx: number, periodIdx: number, actIdx: number) => {
    const activity = data.days[dayIdx].periods[periodIdx].activities[actIdx];
    const key = activityKey(dayIdx, periodIdx, actIdx);
    const fb = getFeedback(key);
    const displayName = fb.updatedName ?? activity.name;
    const hike = isHike(fb.updatedName ? { name: displayName } : activity);
    const ownUrl = fb.updatedName ? fb.updatedUrl : activity.bookingUrl;
    // A hike's map pin or AllTrails page is somewhere to look, not to book.
    const ownBooking = webUrl(activity.bookingUrl);
    const bookingUrl = fb.updatedName || (hike && (isMapUrl(ownBooking) || isAllTrailsUrl(ownBooking)))
      ? undefined
      : ownBooking;
    const where = data.days[dayIdx].location;
    return renderCard({
      key,
      stop: stopByKey.get(key),
      name: activity.name,
      description: activity.description,
      role: stopRole(activity),
      tags: activity.tags,
      photo: stopPhotoFor(data, activity.coords),
      duration: activity.duration,
      cost: activity.cost,
      bookingUrl,
      linkUrl: hike ? hikeUrl(ownUrl, displayName, where) : stopUrl(ownUrl, displayName, where, fb.updatedName ? undefined : activity),
      linkLabel: bookingUrl ? `Book ${displayName}` : displayName,
      notes: dayNotes?.stopNotes.get(key),
      hadNotes: notes.byStop.has(activityNoteKey(dayIdx, periodIdx, actIdx)),
      chip: dayNotes?.chips.get(key),
      footerId: activity.id,
      footerName: activity.name,
      onSubmit: () => handleSubmitFeedback(key, dayIdx, periodIdx, actIdx),
      placeholder: "e.g. 'I'd prefer something more low-key' or 'Replace with a cooking class'",
      downTitle: "Suggest change",
    });
  };

  // A period's meal: the main pick is the stop, with the meal's name as its
  // label; any alternative sits under it as a lighter "Or" card.
  const renderMeal = (dayIdx: number, periodIdx: number) => {
    const period = data.days[dayIdx].periods[periodIdx];
    if (!period.dining || period.dining.length === 0) return null;
    const skipped = (i: number) => skipKeys.has(diningKey(dayIdx, periodIdx, i));
    const main = mainDiningIdx(period.dining, skipped);
    const firstShown = period.dining.findIndex((_, i) => !skipped(i));
    return (
      <div className="space-y-2">
        {period.dining.map((dining, i) => {
          if (skipped(i)) return null;
          const key = diningKey(dayIdx, periodIdx, i);
          const fb = getFeedback(key);
          const isMain = i === main || (main < 0 && i === firstShown);
          return renderCard({
            key,
            stop: i === main ? stopByKey.get(key) : undefined,
            eyebrow: isMain ? (MEAL_LABELS[period.label] ?? 'Dining') : undefined,
            option: !isMain,
            name: dining.name,
            description: dining.description,
            role: 'place',
            photo: stopPhotoFor(data, dining.coords),
            cost: dining.priceRange,
            linkUrl: fb.updatedName
              ? restaurantUrl(fb.updatedUrl, fb.updatedName, data.days[dayIdx].location)
              : restaurantUrl(dining.url, dining.name, data.days[dayIdx].location, dining),
            linkLabel: fb.updatedName ?? dining.name,
            notes: dayNotes?.stopNotes.get(key),
            hadNotes: notes.byStop.has(diningNoteKey(dayIdx, periodIdx, i)),
            chip: dayNotes?.chips.get(key),
            footerId: dining.id,
            footerName: dining.name,
            onSubmit: () => handleSubmitDiningFeedback(key, dayIdx, periodIdx, i),
            placeholder: "e.g. 'Somewhere more casual' or 'I'd prefer seafood'",
            downTitle: "Suggest another",
          });
        })}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Tab navigation — underline style with edit action */}
      <div>
        <div className="flex items-end justify-between border-b border-border">
          <div className="flex gap-5 sm:gap-6 -mb-px">
            {(['overview', 'days', 'bookings'] as Tab[]).map(tab => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                className={cn(
                  "relative pb-3 text-sm font-semibold whitespace-nowrap transition-colors",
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
          {/* The button keeps its 44px tap target, but negative margins stop it
              making this row taller than the tabs (which pushed them down). */}
          {editButton && <div className="pb-3 [&>*]:-my-3">{editButton}</div>}
        </div>
        {editPanel && <div className="mt-4">{editPanel}</div>}
      </div>

      {/* ── Overview ── */}
      {activeTab === 'overview' && (
        <div className="space-y-8">
          {/* Where, how long, when and how much, in one line */}
          <div className="space-y-1">
            <h2 className="text-3xl text-foreground leading-tight">{data.summary.destination}</h2>
            <p className="text-sm text-muted-foreground">
              {[data.summary.duration, data.summary.recommendedDates, totalLabel(data.summary.totalBudget, perPerson, headCount)].filter(Boolean).join(' · ')}
            </p>
            {data.summary.weather && (
              <p className="flex items-start gap-2 pt-2 text-sm text-foreground/80 leading-relaxed">
                <CloudSun className="w-4 h-4 shrink-0 mt-0.5 text-muted-foreground" aria-hidden="true" />
                <span><span className="sr-only">Weather: </span>{data.summary.weather}</span>
              </p>
            )}
          </div>

          {/* The trip's signature moments: photos once they have been looked
              up (lib/tripPictures.ts), a list until then */}
          <div>
            <h4 className="text-base font-bold text-foreground mb-3">Highlights</h4>
            {moments ? (
              <TripMoments moments={moments} onOpen={openMoment} />
            ) : (
              <ul className="space-y-2">
                {data.summary.highlights.map((h, i) => (
                  <li key={i} className="flex items-start gap-3 text-sm text-foreground leading-relaxed">
                    <span aria-hidden="true" className="font-bold leading-6">+</span>
                    <span>{h}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* How the trip runs: one line from the first day to the last */}
          <div>
            <h4 className="text-base font-bold text-foreground mb-4">Trip summary</h4>
            <TripGlance data={data} days={glance.days} bases={glance.bases} onOpenDay={openDay} />
          </div>

          {/* Budget: one line per category, the total at the foot */}
          <div>
            <h4 className="text-base font-bold text-foreground mb-1">Budget</h4>
            {perPerson ? (
              <p className="text-xs text-muted-foreground mb-1">
                {headCount && headCount > 1 ? 'Per person, with shared costs like the stay split evenly' : 'Per person'}
              </p>
            ) : forWhom && (
              <p className="text-xs text-muted-foreground mb-1">
                {headCount === 1 ? 'Estimated for 1 person' : `Estimated for ${headCount} people: each line is the cost for everyone, not per person`}
              </p>
            )}
            <dl className="text-sm">
              {data.budget.items.map((item, i) => (
                <div key={i} className="flex items-baseline justify-between gap-4 py-2 border-b border-border/40">
                  <dt className="text-muted-foreground">{item.category}</dt>
                  <dd className="text-foreground whitespace-nowrap">{inDollars(item.range)}</dd>
                </div>
              ))}
              <div className="flex items-baseline justify-between gap-4 pt-2 font-semibold text-foreground">
                <dt>
                  Total{totals.each
                    ? <span className="font-normal text-muted-foreground"> per person</span>
                    : forWhom && <span className="font-normal text-muted-foreground"> {forWhom}</span>}
                </dt>
                <dd className="whitespace-nowrap">{totals.each ?? data.budget.total}</dd>
              </div>
              {totals.party && (
                <p className="pt-1 text-right text-xs text-muted-foreground">{totals.party}</p>
              )}
            </dl>
          </div>

          {/* Assumptions: trip-wide ones grouped here; ones about a single
              stop or day sit on that day, linked from the foot of the card. */}
          {/* Only with notes of its own: links to the days alone made an
              empty box, and each day shows its notes anyway. */}
          {assumptionGroups.length > 0 && (
            <div className="bg-warning-soft border border-warning/30 rounded-xl p-4 space-y-4">
              <div className="flex items-center gap-2">
                <Info className="w-3.5 h-3.5 text-warning" />
                <span className="text-xs font-semibold text-warning">Before you go</span>
              </div>
              {assumptionGroups.map(group => (
                <div key={group.id}>
                  <p className="text-xs font-semibold text-warning mb-1.5">{group.label}</p>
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
                  <span>More notes are on the days they apply to:</span>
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

          {data.alternatives && data.alternatives.length > 0 && (
            <details className="group rounded-xl border border-border/40 bg-muted/20 p-4">
              <summary className="flex cursor-pointer items-center gap-2 list-none">
                <span className="text-xs font-semibold text-muted-foreground">Also consider</span>
                <span className="text-xs text-muted-foreground/70">{data.alternatives.length} other idea{data.alternatives.length === 1 ? '' : 's'}</span>
                <ChevronRight className="w-3.5 h-3.5 text-muted-foreground ml-auto transition-transform group-open:rotate-90" />
              </summary>
              <ul className="mt-3 space-y-2">
                {data.alternatives.map((alt, i) => (
                  <li key={i} className="text-sm">
                    {alt.url ? (
                      <a href={alt.url} target="_blank" rel="noopener noreferrer" className="font-medium text-foreground underline-offset-2 hover:underline">{alt.title}</a>
                    ) : (
                      <span className="font-medium text-foreground">{alt.title}</span>
                    )}
                    <span className="text-muted-foreground"> — {alt.description}</span>
                  </li>
                ))}
              </ul>
            </details>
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
        <div ref={daysTopRef} className="space-y-4">
          {/* Day strip: each day as its photo, title and what it asks */}
          <div ref={dayStripRef} className="flex gap-2.5 overflow-x-auto pb-1" style={{ scrollbarWidth: 'none' }}>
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
                      {datesByDay[i] && ` · ${dayCardDate(datesByDay[i]!)}`}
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

          {/* The day: what it is, where, and how it hangs together */}
          {activeDay && (
            <div className="space-y-1.5">
              <TripPhoto
                photo={activeDayPhoto}
                alt=""
                width={1200}
                className="!mb-4 h-48 w-full rounded-2xl sm:h-64"
                fallback={null}
              />
              <h3 ref={dayTitleRef} tabIndex={-1} className="text-3xl font-display text-foreground leading-tight focus:outline-none">{activeDay.title}</h3>
              <p className="text-sm text-muted-foreground">
                {[activeDayDate && dayHeadingDate(activeDayDate), activeDay.location, activeDay.transitNote].filter(Boolean).join(' · ')}
              </p>
              {dayFacts.length > 0 && (
                <dl aria-label="Day at a glance" className="!mt-3 flex flex-wrap gap-x-8 gap-y-2 border-y border-border py-3">
                  {dayFacts.map(f => (
                    <div key={f.label} title={f.hint}>
                      <dt className="text-xs text-muted-foreground">{f.label}</dt>
                      <dd className="text-sm font-medium text-foreground">{f.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {dayNotes && dayNotes.banners.length > 0 && (
                <div className="pt-1.5">
                  <DayBanners banners={dayNotes.banners} />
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
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1 text-xs text-muted-foreground">
                {mapOpen ? (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    {sections.map(section => (
                      <span key={section.label} className="inline-flex items-center gap-1.5">
                        <span aria-hidden="true" className={cn("w-2.5 h-2.5 rounded-full", `trv-stop-badge--${periodTone(section.label)}`)} />
                        {section.label}
                      </span>
                    ))}
                  </div>
                ) : (
                  <span>Map of {pinnedCount} stop{pinnedCount === 1 ? '' : 's'}</span>
                )}
                <button
                  type="button"
                  onClick={() => toggleMap(!mapOpen)}
                  aria-expanded={mapOpen}
                  className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline underline-offset-4 hover:text-foreground"
                >
                  {mapOpen ? 'Hide map' : 'Show map'}
                </button>
              </div>
              {mapOpen && (
                <MapBoundary key={activeDayIdx}>
                  <Suspense fallback={<div className="h-64 sm:h-80 w-full rounded-2xl bg-muted/30" />}>
                    <DayMap
                      stops={dayStops}
                      activeKey={activeStopKey}
                      onSelect={handleSelectStop}
                      label={`Map of day ${activeDay.dayNumber}: ${pinnedCount} stops in visit order`}
                    />
                  </Suspense>
                </MapBoundary>
              )}
            </div>
          )}

          {/* Jump links: the whole day is on one page, so its parts are places
              to scroll to, not filters. Only parts with something in them. The
              next day rides along at the end, in reach from anywhere. */}
          {(sections.length > 1 || (sections.length > 0 && nextDay)) && (
            <div className="sticky top-[var(--itinerary-sticky-top,0px)] z-10 bg-card border-b border-border flex items-center justify-between gap-3">
              {sections.length > 1 && (
                <nav aria-label="Jump to part of the day" className="flex gap-3.5 sm:gap-6">
                  {sections.map(section => {
                    const Icon = PERIOD_ICONS[section.label as keyof typeof PERIOD_ICONS] || Sun;
                    const current = currentSectionIdx === section.periodIdx;
                    return (
                      <a
                        key={section.periodIdx}
                        href={`#${periodDomId(activeDayIdx, section.periodIdx)}`}
                        onClick={e => { e.preventDefault(); jumpToPeriod(section.periodIdx); }}
                        aria-current={current ? 'location' : undefined}
                        className={cn(
                          "relative inline-flex items-center gap-1.5 min-h-[44px] text-sm font-medium transition-colors",
                          current ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <Icon aria-hidden="true" className="hidden sm:block w-3.5 h-3.5 shrink-0" />
                        {section.label}
                        {current && <span aria-hidden="true" className="absolute left-0 right-0 -bottom-px h-0.5 bg-primary rounded-full" />}
                      </a>
                    );
                  })}
                </nav>
              )}
              {nextDay && (
                <button
                  type="button"
                  onClick={goToNextDay}
                  aria-label={`Next: Day ${nextDay.dayNumber}, ${nextDay.title}`}
                  className="group ml-auto inline-flex min-h-[44px] shrink-0 items-center gap-1.5 text-sm font-medium text-primary transition-colors hover:text-foreground"
                >
                  <span className="max-[359px]:hidden">Day {nextDay.dayNumber}</span>
                  <ArrowRight aria-hidden="true" className="h-4 w-4 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
                </button>
              )}
            </div>
          )}

          {/* The day, in visit order, one section per part of the day. */}
          {activeDay && sections.map(section => {
            const Icon = PERIOD_ICONS[section.label as keyof typeof PERIOD_ICONS] || Sun;
            const headingId = `${periodDomId(activeDayIdx, section.periodIdx)}-h`;
            const periodNotes = section.notePeriods.flatMap(p => dayNotes?.periodNotes.get(p) ?? []);
            return (
              <section
                key={section.periodIdx}
                id={periodDomId(activeDayIdx, section.periodIdx)}
                data-period-idx={section.periodIdx}
                aria-labelledby={headingId}
                className="isolate scroll-mt-[calc(var(--itinerary-sticky-top,0px)+64px)] pt-3"
              >
                <div className="flex items-center gap-2 mb-3 pb-2 border-b border-foreground">
                  <Icon className="w-4 h-4 text-muted-foreground" />
                  <h4 id={headingId} className="font-semibold text-foreground">{section.label}</h4>
                </div>
                <div className="space-y-3">
                  <InlineNotes items={periodNotes} />
                  {section.items.map(item => {
                    const p = item.periodIdx;
                    const stop = item.kind === 'activity'
                      ? stopByKey.get(activityKey(activeDayIdx, p, item.itemIdx))
                      : stopByKey.get(diningKey(activeDayIdx, p, mainDiningIdx(activeDay.periods[p].dining, i => skipKeys.has(diningKey(activeDayIdx, p, i)))));
                    return (
                      <Fragment key={item.kind === 'activity' ? `p${p}-a${item.itemIdx}` : `p${p}-dining`}>
                        {stop && renderLeg(stop)}
                        {item.kind === 'activity' ? renderActivity(activeDayIdx, p, item.itemIdx) : renderMeal(activeDayIdx, p)}
                      </Fragment>
                    );
                  })}
                </div>
              </section>
            );
          })}
          {/* The end of the day leads on to the next: plain text, matching the
              jump bar's link, so it never reads as one more stop. */}
          {nextDay && (
            <div className="!mt-6 flex justify-end border-t border-border pt-1">
              <button
                type="button"
                onClick={goToNextDay}
                aria-label={`Next day: Day ${nextDay.dayNumber}, ${nextDay.title}`}
                className="group inline-flex min-h-[44px] items-center gap-1.5 text-sm font-medium text-primary transition-colors hover:text-foreground"
              >
                Next day
                <ArrowRight aria-hidden="true" className="h-4 w-4 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
              </button>
            </div>
          )}
          {(data.days.some(day => dayPictureFor(data, day)?.photo) || Object.values(data.stopPhotos ?? {}).some(Boolean)) && (
            <p className="text-[11px] text-muted-foreground">
              Photos from Google Maps{stopPhotoCredits.length > 0 && `. Stops by ${stopPhotoCredits.join(', ')}`}
            </p>
          )}
        </div>
      )}

      {/* ── Bookings: flights, stays, then everything else to reserve ── */}
      {activeTab === 'bookings' && (
        <div className="space-y-8">
          {!flightsShown && data.accommodation.length === 0 && reservations.length === 0 && lockedReservations === 0 && (
            <p className="text-sm text-muted-foreground text-center py-6">Nothing to book ahead for this trip.</p>
          )}
          {/* Flights */}
          {flightsShown && (
            <div>
              <h4 className="text-base font-bold text-foreground mb-1">Flights</h4>
              {data.flights.context && (
                <p className="mb-3 text-xs text-muted-foreground">{data.flights.context}</p>
              )}
              <div className="space-y-2">
                {data.flights.options.map((f, i) => (
                  <a
                    key={i}
                    href={f.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-start justify-between gap-3 p-4 border border-border rounded-xl hover:bg-muted/30 transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">
                        {f.route || f.description}
                        {f.viaCity && <span className="font-normal text-muted-foreground"> · via {f.viaCity}</span>}
                      </p>
                      {(f.airline || f.stops || f.duration || f.departureTime) && (
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {[f.airline, f.stops, f.duration, f.departureTime ? `departs ${f.departureTime}` : ''].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </div>
                    <span className="text-sm font-semibold text-foreground text-right shrink-0 max-w-[50%]">{f.price}</span>
                  </a>
                ))}
              </div>
            </div>
          )}

          {/* Where to stay */}
          {data.accommodation.length > 0 && (
            <div>
              <h4 className="text-base font-bold text-foreground mb-1">Where to stay</h4>
              {exampleDates && firstStay && lastStay && (
                <p className="mb-3 text-xs text-muted-foreground">
                  Links use {flightDates ? 'the same dates as the flights' : 'example dates'} ({shortDate(firstStay.checkin)} – {shortDate(lastStay.checkout)}).
                </p>
              )}
              <div className="space-y-4">
                {data.accommodation.map((loc, i) => (
                  <div key={i}>
                    <div className="mb-2">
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
                        const { price, perNight, note } = splitStayPrice(opt.pricePerNight);
                        const cardBody = (
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <p className="text-sm font-medium text-foreground">{opt.name}</p>
                                {opt.isPrimary && loc.options.length > 1 && (
                                  <span className="text-xs text-muted-foreground">Top pick</span>
                                )}
                              </div>
                              {opt.why && (
                                <p className="text-xs text-muted-foreground mt-1">{opt.why}</p>
                              )}
                              {note && (
                                <p className="text-xs text-muted-foreground mt-1">{note}</p>
                              )}
                            </div>
                            {/* Capped and free to wrap, so no price can squeeze out the name */}
                            <div className="flex items-center gap-2 shrink-0 max-w-[50%]">
                              <span className="min-w-0 text-right text-sm font-semibold text-foreground">
                                {price}
                                {perNight && <span className="text-xs font-normal text-muted-foreground">/night</span>}
                              </span>
                              {cardUrl && (
                                <ExternalLink className="w-3.5 h-3.5 shrink-0 text-muted-foreground group-hover:text-foreground transition-colors" />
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

          {/* Everything else to book ahead: tickets, tours, tables */}
          {(reservations.length > 0 || lockedReservations > 0) && (
            <div>
              <h4 className="text-base font-bold text-foreground mb-1">Reserve ahead</h4>
              <ul>
                {reservations.map((item, i) => (
                  <li key={i} className="flex items-start justify-between gap-3 py-3 border-b border-border/40">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">{item.item}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {[item.leadTime, item.estimatedCost].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                    {item.url && (
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="shrink-0 inline-flex items-center gap-1 min-h-11 text-sm font-medium text-primary underline underline-offset-4 hover:text-foreground"
                      >
                        Book
                      </a>
                    )}
                  </li>
                ))}
              </ul>
              {lockedReservations > 0 && (onUnlockRequest || lockedNote) && (
                <div className="mt-3">
                  <LockedPanel
                    onUnlock={onUnlockRequest}
                    note={lockedNote && { body: lockedNote.bookings }}
                    rows={Math.max(lockedReservations, 2)}
                    compact
                    label={lockedLabel}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
