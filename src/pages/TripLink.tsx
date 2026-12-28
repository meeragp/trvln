import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { ArrowRight, Loader2, Star } from "lucide-react";
import { ItineraryOutput } from "@/components/ItineraryOutput";
import { ItinerarySwitcher } from "@/components/ItinerarySwitcher";
import { TripCompare } from "@/components/TripCompare";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { sanitizeDeep } from "@/lib/share";
import { isRenderableItinerary } from "@/lib/itineraryEdit";
import { cn } from "@/lib/utils";
import { coverKey } from "@/lib/tripPictures";
import {
  coverInfo, isFeedbackToken, isJoined, joinLink, pickOption, viewLink,
  type CoverInfo, type FeedbackState, type JoinedView, type LinkOptions, type LinkTarget, type LinkView, type MyIdea,
} from "@/lib/groupFeedback";
import { StopReactionBar, TakeCard } from "@/components/InviteeFeedback";
import { IdeasCard, useIdeaPolling } from "@/components/InviteeIdeas";
import type { LockedNote } from "@/components/StructuredItinerary";
import type { ItineraryData } from "@/types/itinerary";
import type { ItineraryVariant } from "@/pages/Index";

type LoadState =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "error" }
  | { status: "gated"; view: LinkView }
  | { status: "ready"; view: JoinedView; itinerary: ItineraryData };

// Joined views carry the plan; check it's one we can draw before showing it.
const toState = (view: LinkView): LoadState => {
  if (!isJoined(view)) return { status: "gated", view };
  const itinerary = view.version.itinerary;
  return isRenderableItinerary(itinerary) ? { status: "ready", view, itinerary } : { status: "missing" };
};

// Locked days are the organizer's preview: say so, since friends can't unlock.
const lockedNoteFor = (organizer: string | null): LockedNote => {
  const who = organizer ?? "Whoever shared this";
  // Saying why matters: otherwise a half-empty day reads as a broken plan.
  return {
    day: {
      title: "Not planned yet",
      body: `${who} is planning on a preview, which maps out the first days in full. This day fills in once the whole trip is unlocked.`,
    },
    bookings: `More to book shows up once ${organizer ?? "the organizer"} unlocks the whole trip.`,
  };
};

// A theme someone shared for feedback, as their friends see it: mobile first,
// no account. The visitor gives a first name once (remembered on this device)
// before the server sends any of the plan, then sees it and says what they
// think: an overall take, a vibe check, and reactions on single stops.
//
// A whole-trip link carries every option the organizer is weighing. Friends
// see them all as cards and side by side, open each to give their take on it
// (the same take, vibes, ideas and stop reactions as a one-plan link), and
// say which one they'd pick. Only the organizer sees anyone's pick.
export default function TripLink() {
  const { token } = useParams<{ token: string }>();
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [cover, setCover] = useState<CoverInfo | null>(null);
  const [version, setVersion] = useState<number | undefined>(undefined);
  // The option on screen, once the friend has chosen one (whole-trip links).
  const [optionId, setOptionId] = useState<string | undefined>(undefined);
  const [comparing, setComparing] = useState(false);
  const optionTop = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    if (!isFeedbackToken(token)) { setState({ status: "missing" }); return; }
    (async () => {
      try {
        const view = sanitizeDeep(await viewLink(optionId ? { token, variantId: optionId } : token, version));
        if (cancelled) return;
        setState(toState(view));
      } catch (e) {
        if (cancelled) return;
        setState({ status: (e as { status?: number }).status === 404 ? "missing" : "error" });
      }
    })();
    return () => { cancelled = true; };
  }, [token, version, optionId]);

  const hasCover = (state.status === "ready" || state.status === "gated") && state.view.trip.hasCover;
  useEffect(() => {
    if (!hasCover || !token) return;
    let cancelled = false;
    void coverInfo(token).then(info => { if (!cancelled) setCover(info); });
    return () => { cancelled = true; };
  }, [hasCover, token]);

  // Links are private by obscurity: keep them out of search results.
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => { meta.remove(); };
  }, []);

  const pageTitle = state.status === "ready" || state.status === "gated" ? state.view.trip.title : null;
  useEffect(() => {
    if (!pageTitle) return;
    const previous = document.title;
    document.title = `${pageTitle} · Travellin'`;
    return () => { document.title = previous; };
  }, [pageTitle]);

  // Your ideas, and polling while any is still being read.
  const setIdeas = (ideas: MyIdea[]) =>
    setState(s => (s.status === "ready"
      ? { ...s, view: { ...s.view, feedback: { ...s.view.feedback, mine: { ...s.view.feedback.mine, ideas: sanitizeDeep(ideas) } } } }
      : s));
  const myIdeasNow = state.status === "ready" ? state.view.feedback.mine.ideas ?? [] : [];
  const options = state.status === "ready" ? state.view.options : undefined;
  // Feedback calls on a whole-trip link say which option they're about.
  const link: LinkTarget = options ? { token: token ?? "", variantId: options.active } : token ?? "";
  useIdeaPolling(link, myIdeasNow, setIdeas);

  if (state.status === "loading") {
    return (
      <Shell>
        <div className="flex items-center justify-center py-32">
          <div className="w-10 h-10 rounded-full border-4 border-primary/30 border-t-primary animate-spin" />
        </div>
      </Shell>
    );
  }

  if (state.status !== "ready" && state.status !== "gated") {
    return (
      <Shell>
        <div className="px-5 py-24 text-center">
          <h1 className="mb-3 font-display text-4xl leading-tight">
            {state.status === "error" ? "Couldn't load this trip" : "This link is turned off"}
          </h1>
          <p className="mb-6 text-base text-muted-foreground">
            {state.status === "error"
              ? "Check your connection and try again."
              : "Whoever sent it may have stopped sharing, or the trip was deleted."}
          </p>
          <a href="/" className="inline-flex min-h-11 items-center text-base underline underline-offset-4 hover:text-primary">
            Plan a trip of your own
          </a>
        </div>
      </Shell>
    );
  }

  const { view } = state;
  const organizer = view.trip.organizerName;
  const setFeedback = (next: FeedbackState) =>
    setState(s => (s.status === "ready"
      ? { ...s, view: { ...s.view, feedback: { ...s.view.feedback, mine: next.mine, status: next.status } } }
      : s));
  const wholeTrip = !!view.trip.optionCount;

  // Open another option: its plan and your feedback on it come from the server.
  const openOption = (id: string) => {
    setComparing(false);
    setVersion(undefined);
    setOptionId(id);
    // After the side-by-side view (if open) has collapsed, or the header moves.
    requestAnimationFrame(() => optionTop.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }));
  };
  const setOptions = (update: (o: LinkOptions) => LinkOptions) =>
    setState(s => (s.status === "ready" && s.view.options ? { ...s, view: { ...s.view, options: update(s.view.options) } } : s));

  return (
    <Shell>
      <main className="mx-auto max-w-4xl pb-20">
        <Hero view={view} cover={cover} />

        {state.status === "gated" ? (
          <>
            <section className="relative z-10 mx-3 -mt-5 rounded-3xl bg-card px-5 pt-6 pb-5 shadow-medium">
              <JoinForm
                token={token!}
                cta={wholeTrip ? "See the options" : "See the plan"}
                onJoined={joined => setState(toState(sanitizeDeep(joined)))}
              />
            </section>
            <HowItWorks organizer={organizer} optionCount={view.trip.optionCount} />
          </>
        ) : (
          <>
            {options && (
              <OptionsCard
                name={state.view.me.name}
                organizer={organizer}
                options={options}
                activeWeighedIn={!!state.view.feedback.mine.overall}
                comparing={comparing}
                onCompare={() => setComparing(c => !c)}
                onOpen={openOption}
              />
            )}
            {options && comparing && (
              <div className="mx-3 mt-4">
                <TripCompare
                  variants={optionVariants(options)}
                  loadingVariants={{}}
                  onOpen={i => openOption(options.list[i].id)}
                  readOnly
                />
              </div>
            )}

            {options && (
              <div ref={optionTop} className="scroll-mt-16">
                <OptionHeader
                  token={token!}
                  options={options}
                  organizer={organizer}
                  loading={!!optionId && optionId !== options.active}
                  onPicked={myPick => setOptions(o => ({ ...o, myPick }))}
                />
              </div>
            )}

            {state.view.feedback.open ? (
              <TakeCard
                key={`${options?.active ?? ""}:${state.view.version.number}`}
                link={link}
                organizer={organizer}
                name={state.view.me.name}
                feedback={state.view.feedback}
                vibeSections={state.view.feedback.vibeSections}
                onChange={setFeedback}
                planLabel={options ? optionLabel(options) : undefined}
                raised={!options}
              />
            ) : (
              <section className={cn("relative z-10 mx-3 rounded-3xl bg-card px-5 py-5 shadow-medium", options ? "mt-3" : "-mt-5")}>
                <p className="text-base text-foreground">
                  This is an earlier version. Feedback goes on the latest one.
                </p>
              </section>
            )}

            {state.view.feedback.open && (
              <IdeasCard
                key={options?.active}
                link={link}
                organizer={organizer}
                ideas={myIdeasNow}
                onIdeas={setIdeas}
              />
            )}

            <WhatChanged view={state.view} organizer={organizer} />

            <h2 className="px-5 pt-8 pb-3 font-display text-2xl text-foreground">
              {options ? `The ${optionLabel(options)} plan` : "The plan"}
            </h2>
            <VersionBar view={state.view} onPick={setVersion} />

            <div
              className="mx-2 bg-card rounded-2xl shadow-medium sm:mx-4"
              // Tucked 1px under the top bar (45px here), so nothing shows between.
              style={{ '--itinerary-sticky-top': '44px' } as CSSProperties}
            >
              <div className="p-4 sm:p-6">
                <ItineraryOutput
                  key={`${options?.active ?? ""}:${state.view.version.number}`}
                  itinerary={JSON.stringify(state.itinerary)}
                  structuredData={state.itinerary}
                  isLoading={false}
                  tripPreferences={state.view.trip.preferences}
                  readOnly
                  lockedNote={lockedNoteFor(organizer)}
                  renderStopFooter={state.view.feedback.open ? stop => (
                    <StopReactionBar
                      link={link}
                      stopId={stop.id}
                      stopName={stop.name}
                      current={state.view.feedback.mine.stops[stop.id]}
                      onChange={setFeedback}
                      ideas={myIdeasNow}
                      onIdeas={setIdeas}
                    />
                  ) : undefined}
                />
              </div>
            </div>

            {options && options.list.length > 1 && (
              <NextOption options={options} onOpen={openOption} />
            )}
          </>
        )}
      </main>
    </Shell>
  );
}

const optionLabel = (options: LinkOptions) => {
  const o = options.list.find(x => x.id === options.active);
  return o ? `${o.emoji} ${o.name}`.trim() : "this plan";
};

// The option cards and side-by-side view are the organizer's own components,
// which take the app's variant shape; an option is a read-only subset of it.
const optionVariants = (options: LinkOptions): ItineraryVariant[] =>
  options.list.map(o => ({
    id: o.id,
    name: o.name,
    emoji: o.emoji,
    tagline: o.tagline ?? "",
    content: JSON.stringify(o.itinerary),
    structuredData: isRenderableItinerary(o.itinerary) ? (o.itinerary as ItineraryData) : undefined,
    // The organizer's card photo, ahead of one from the plan's own pictures.
    ...(o.cover ? { cover: { for: coverKey({ name: o.name, tagline: o.tagline ?? "" }), photo: o.cover } } : {}),
  }) as ItineraryVariant);

// What a friend sees first on a whole-trip link: every option, which one is
// open, which they've given their take on, and which they'd pick.
function OptionsCard({ name, organizer, options, activeWeighedIn, comparing, onCompare, onOpen }: {
  name: string;
  organizer: string | null;
  options: LinkOptions;
  activeWeighedIn: boolean;
  comparing: boolean;
  onCompare: () => void;
  onOpen: (id: string) => void;
}) {
  const who = organizer ?? "The organizer";
  const variants = optionVariants(options);
  const activeIndex = Math.max(0, options.list.findIndex(o => o.id === options.active));
  const marks = Object.fromEntries(options.list.map(o => {
    const took = o.id === options.active ? activeWeighedIn : o.weighedIn;
    const parts = [o.id === options.myPick ? "★ Your pick" : null, took ? "✓ Take sent" : null].filter(Boolean);
    return [o.id, parts.join(" · ")];
  }));
  const done = options.list.filter(o => (o.id === options.active ? activeWeighedIn : o.weighedIn)).length;

  return (
    <section aria-labelledby="options-heading" className="relative z-10 mx-3 -mt-5 rounded-3xl bg-card px-4 pt-5 pb-4 shadow-medium">
      <p className="px-1 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">Hi {name}</p>
      <h2 id="options-heading" className="mt-1 px-1 font-display text-[28px] leading-tight text-foreground">
        {options.list.length} ways to do this trip
      </h2>
      <p className="mt-1 px-1 text-sm text-muted-foreground">
        {who} is deciding between these. Open each one to say what you think, then pick your favorite.
      </p>
      <div className="mt-4">
        <ItinerarySwitcher
          variants={variants}
          activeIndex={activeIndex}
          onSelect={i => onOpen(options.list[i].id)}
          loadingVariants={{}}
          noneActive={comparing}
          marks={marks}
        />
      </div>
      <div className="mt-3 flex items-center justify-between gap-3 px-1 text-sm">
        <span className="text-muted-foreground">
          {done === 0 ? "No takes sent yet" : `Your take on ${done} of ${options.list.length}`}
          {options.myPick ? " · picked" : ""}
        </span>
        <button
          type="button"
          onClick={onCompare}
          aria-pressed={comparing}
          className="min-h-11 font-medium text-primary underline underline-offset-4 hover:text-foreground"
        >
          {comparing ? "Hide side by side" : "Compare side by side"}
        </button>
      </div>
    </section>
  );
}

// The open option: which one it is, and "I'd pick this one".
function OptionHeader({ token, options, organizer, loading, onPicked }: {
  token: string;
  options: LinkOptions;
  organizer: string | null;
  loading: boolean;
  onPicked: (myPick: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const index = options.list.findIndex(o => o.id === options.active);
  const option = options.list[index];
  if (!option) return null;
  const picked = options.myPick === option.id;
  const other = options.list.find(o => o.id === options.myPick && o.id !== option.id);

  const toggle = async () => {
    if (busy) return;
    const next = picked ? null : option.id;
    const before = options.myPick;
    setBusy(true);
    setError(null);
    onPicked(next);
    try {
      onPicked((await pickOption(token, next)).myPick);
    } catch {
      onPicked(before);
      setError("That didn't save. Try again?");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="This option" className="mx-3 mt-6 px-2">
      <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-primary">
        Option {index + 1} of {options.list.length}
        {loading && <Loader2 aria-label="Loading" className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
      </p>
      <h2 className="mt-1 font-display text-3xl leading-tight text-foreground">
        {option.emoji} {option.name}
      </h2>
      {option.tagline && <p className="mt-1 text-sm text-muted-foreground">{option.tagline}</p>}
      <button
        type="button"
        onClick={toggle}
        disabled={busy}
        aria-pressed={picked}
        className={cn(
          "mt-3 inline-flex min-h-11 items-center gap-2 rounded-full border-2 px-4 text-sm font-semibold transition-colors",
          picked ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-foreground hover:border-foreground/40",
        )}
      >
        <Star className={cn("h-4 w-4", picked && "fill-current")} />
        {picked ? "Your pick" : other ? "Pick this one instead" : "I'd pick this one"}
      </button>
      <p className="mt-1.5 text-xs text-muted-foreground">
        {picked ? "Tap again to take it back. " : ""}Only {organizer ?? "the organizer"} sees your pick.
      </p>
      {error && <p role="alert" className="mt-1 text-sm text-destructive">{error}</p>}
    </section>
  );
}

// At the end of one plan: on to the next, so every option gets a look.
function NextOption({ options, onOpen }: { options: LinkOptions; onOpen: (id: string) => void }) {
  const index = options.list.findIndex(o => o.id === options.active);
  const next = options.list[(index + 1) % options.list.length];
  if (!next || next.id === options.active) return null;
  return (
    <div className="mx-3 mt-6">
      <Button
        type="button"
        variant="outline"
        onClick={() => onOpen(next.id)}
        className="h-14 w-full justify-between rounded-2xl px-5 text-base font-semibold"
      >
        <span className="truncate">Next: {next.emoji} {next.name}</span>
        <ArrowRight className="h-4 w-4 shrink-0" />
      </Button>
    </div>
  );
}

// The trip is the headline: cover photo (or a branded stand-in) with the ask
// and the trip laid over it. The photo credit Google requires sits under it.
function Hero({ view, cover }: { view: LinkView; cover: CoverInfo | null }) {
  const organizer = view.trip.organizerName;
  const [photoFailed, setPhotoFailed] = useState(false);
  const photo = cover && !photoFailed ? cover : null;
  return (
    <figure>
      <div className="relative isolate overflow-hidden bg-secondary text-secondary-foreground sm:mx-4 sm:mt-4 sm:rounded-3xl">
        {photo ? (
          <img
            src={photo.imageUrl}
            alt=""
            onError={() => setPhotoFailed(true)}
            className="absolute inset-0 -z-10 h-full w-full object-cover"
            referrerPolicy="no-referrer"
          />
        ) : (
          // No photo (or not loaded yet): the brand's sun over the dark ground.
          <div aria-hidden className="absolute -right-10 -top-12 -z-10 h-44 w-44 rounded-full bg-marigold/90" />
        )}
        <div aria-hidden className="absolute inset-0 -z-10 bg-gradient-to-t from-black/75 via-black/30 to-black/5" />
        <div className="flex min-h-[260px] flex-col justify-end px-5 pt-10 pb-10 sm:min-h-[300px]">
          <p className="mb-3 inline-flex w-fit items-center gap-1.5 rounded-full bg-marigold px-3 py-1 text-sm font-semibold text-foreground">
            {organizer ? `${organizer} wants your take` : "Your crew wants your take"}
          </p>
          <h1 className="font-display text-5xl leading-[0.95] text-white drop-shadow-sm">{view.trip.title}</h1>
          {(view.trip.dates || view.trip.optionCount) && (
            <p className="mt-2 text-base font-medium text-white/90">
              {[view.trip.dates, view.trip.optionCount ? `${view.trip.optionCount} ways to do it` : null].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
        {photo && photo.attributions.length > 0 && (
          <figcaption className="absolute right-3 top-2 max-w-[70%] truncate text-right text-[11px] text-white/80 [text-shadow:0_1px_2px_rgb(0_0_0/0.6)]">
            Photo:{" "}
            {photo.attributions.map((a, i) => (
              <span key={i}>
                {i > 0 && ", "}
                {a.uri
                  ? <a href={a.uri} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">{a.displayName}</a>
                  : a.displayName}
              </span>
            ))}
            {" "}via Google Maps
          </figcaption>
        )}
      </div>
    </figure>
  );
}

function HowItWorks({ organizer, optionCount }: { organizer: string | null; optionCount?: number }) {
  const who = organizer ?? "The organizer";
  const steps = optionCount ? [
    { title: "Compare the options", body: `${optionCount} ways to do the trip, every day and every stop.` },
    { title: "Pick your favorite", body: "And say what you'd change in each. Under a minute a plan." },
    { title: `${who} decides`, body: "The group's pick becomes the trip, tuned with everyone's feedback." },
  ] : [
    { title: "Peek at the plan", body: "Every day, every stop." },
    { title: "Say what you think", body: "Love it, tweak it, or flag a stop. Under a minute." },
    { title: `${who} tunes it`, body: "The next version is shaped by the whole group." },
  ];
  return (
    <section aria-labelledby="how-it-works" className="px-5 pt-8">
      <h2 id="how-it-works" className="mb-4 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        How it works
      </h2>
      <ol className="space-y-4">
        {steps.map((step, i) => (
          <li key={i} className="flex gap-3.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent font-display text-lg text-foreground">
              {i + 1}
            </span>
            <div>
              <p className="text-base font-semibold text-foreground">{step.title}</p>
              <p className="text-sm text-muted-foreground">{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-background">
      <div className="sticky top-0 z-30 bg-background/95 backdrop-blur-sm border-b border-border">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-4 py-3">
          <a href="/" className="flex items-center gap-2">
            <img src="/favicon.svg" alt="" className="w-5 h-5" />
            <span className="font-display text-lg leading-none">Travellin'</span>
          </a>
          <a href="/" className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors">
            Plan your own trip
          </a>
        </div>
      </div>
      {children}
    </div>
  );
}

function JoinForm({ token, cta, onJoined }: {
  token: string;
  cta: string;
  onJoined: (view: JoinedView) => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      onJoined(await joinLink(token, name));
    } catch {
      setError("That didn't go through. Try again?");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <label htmlFor="first-name" className="block font-display text-[28px] leading-tight text-foreground">
        What's your first name?
      </label>
      <Input
        id="first-name"
        value={name}
        onChange={e => setName(e.target.value)}
        autoComplete="given-name"
        autoCapitalize="words"
        enterKeyHint="go"
        maxLength={40}
        placeholder="e.g. Sam"
        className="mt-4 h-14 rounded-2xl text-lg"
      />
      <Button type="submit" disabled={!name.trim() || busy} className="mt-3 h-14 w-full rounded-2xl text-base font-semibold">
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <>{cta} <ArrowRight className="w-4 h-4" /></>}
      </Button>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
    </form>
  );
}

const CHANGE_ICON: Record<string, string> = { swap: "🔁", reorder: "↪️", cut: "✂️", add: "➕", edit: "✏️" };

// What a new version changed and why. Reasons cite feedback by count, never
// by name: the server checks that before a version goes out.
function WhatChanged({ view, organizer }: { view: JoinedView; organizer: string }) {
  const log = view.version.changelog;
  if (view.version.number < 2 || !log.length) return null;
  return (
    <section aria-label="What changed" className="mx-3 mt-4 rounded-3xl border border-border bg-card px-5 py-5">
      <p className="text-xs font-semibold uppercase tracking-[0.14em] text-primary">New in version {view.version.number}</p>
      <p className="mt-1 font-display text-xl text-foreground">{organizer} updated the plan with everyone's feedback</p>
      <ul className="mt-3 space-y-3">
        {log.map((c, i) => (
          <li key={i} className="flex gap-3">
            <span aria-hidden className="mt-0.5 text-base leading-none">{CHANGE_ICON[c.changeType ?? ""] ?? "•"}</span>
            <span className="text-sm">
              <span className="block font-semibold text-foreground">{c.summary}</span>
              {c.reason && <span className="block text-foreground/75">{c.reason}</span>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function VersionBar({ view, onPick }: { view: JoinedView; onPick: (n: number | undefined) => void }) {
  if (view.versions.length < 2) return null;
  const latest = view.versions[view.versions.length - 1].number;
  return (
    <div className="flex items-center justify-between gap-3 px-5 pb-3 text-sm">
      <span className="text-muted-foreground">
        {view.version.isCurrent ? `Version ${view.version.number}, the latest` : `You're looking at version ${view.version.number}`}
      </span>
      {view.version.isCurrent ? (
        <select
          aria-label="See an earlier version"
          className="min-h-11 rounded-xl border border-input bg-card px-3"
          value={view.version.number}
          onChange={e => onPick(Number(e.target.value) === latest ? undefined : Number(e.target.value))}
        >
          {view.versions.map(v => <option key={v.number} value={v.number}>Version {v.number}</option>)}
        </select>
      ) : (
        <button type="button" onClick={() => onPick(undefined)} className="min-h-11 underline underline-offset-4 hover:text-primary">
          See the latest
        </button>
      )}
    </div>
  );
}
