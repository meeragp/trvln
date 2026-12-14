import { useEffect, useState, type CSSProperties, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { ArrowRight, Loader2 } from "lucide-react";
import { ItineraryOutput } from "@/components/ItineraryOutput";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { sanitizeDeep } from "@/lib/share";
import { isRenderableItinerary } from "@/lib/itineraryEdit";
import {
  coverInfo, isFeedbackToken, isJoined, joinLink, viewLink,
  type CoverInfo, type FeedbackState, type JoinedView, type LinkView, type MyIdea,
} from "@/lib/groupFeedback";
import { StopReactionBar, TakeCard } from "@/components/InviteeFeedback";
import { IdeasCard, useIdeaPolling } from "@/components/InviteeIdeas";
import type { LockedNote } from "@/components/StructuredItinerary";
import type { ItineraryData } from "@/types/itinerary";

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
export default function TripLink() {
  const { token } = useParams<{ token: string }>();
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [cover, setCover] = useState<CoverInfo | null>(null);
  const [version, setVersion] = useState<number | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    if (!isFeedbackToken(token)) { setState({ status: "missing" }); return; }
    (async () => {
      try {
        const view = sanitizeDeep(await viewLink(token, version));
        if (cancelled) return;
        setState(toState(view));
      } catch (e) {
        if (cancelled) return;
        setState({ status: (e as { status?: number }).status === 404 ? "missing" : "error" });
      }
    })();
    return () => { cancelled = true; };
  }, [token, version]);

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
  useIdeaPolling(token ?? "", myIdeasNow, setIdeas);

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

  return (
    <Shell>
      <main className="mx-auto max-w-2xl pb-20">
        <Hero view={view} cover={cover} />

        {state.status === "gated" ? (
          <>
            <section className="relative z-10 mx-3 -mt-5 rounded-3xl bg-card px-5 pt-6 pb-5 shadow-medium">
              <JoinForm token={token!} onJoined={joined => setState(toState(sanitizeDeep(joined)))} />
            </section>
            <HowItWorks organizer={organizer} />
          </>
        ) : (
          <>
            {state.view.feedback.open ? (
              <TakeCard
                key={state.view.version.number}
                token={token!}
                organizer={organizer}
                name={state.view.me.name}
                feedback={state.view.feedback}
                vibeSections={state.view.feedback.vibeSections}
                onChange={setFeedback}
              />
            ) : (
              <section className="relative z-10 mx-3 -mt-5 rounded-3xl bg-card px-5 py-5 shadow-medium">
                <p className="text-base text-foreground">
                  This is an earlier version. Feedback goes on the latest one.
                </p>
              </section>
            )}

            {state.view.feedback.open && (
              <IdeasCard token={token!} organizer={organizer} ideas={myIdeasNow} onIdeas={setIdeas} />
            )}

            <WhatChanged view={state.view} organizer={organizer} />

            <h2 className="px-5 pt-8 pb-3 font-display text-2xl text-foreground">The plan</h2>
            <VersionBar view={state.view} onPick={setVersion} />

            <div
              className="mx-2 bg-card rounded-2xl shadow-medium sm:mx-4"
              style={{ '--itinerary-sticky-top': '57px' } as CSSProperties}
            >
              <div className="p-4 sm:p-6">
                <ItineraryOutput
                  key={state.view.version.number}
                  itinerary={JSON.stringify(state.itinerary)}
                  structuredData={state.itinerary}
                  isLoading={false}
                  tripPreferences={state.view.trip.preferences}
                  readOnly
                  lockedNote={lockedNoteFor(organizer)}
                  renderStopFooter={state.view.feedback.open ? stop => (
                    <StopReactionBar
                      token={token!}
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
          </>
        )}
      </main>
    </Shell>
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
          {view.trip.dates && <p className="mt-2 text-base font-medium text-white/90">{view.trip.dates}</p>}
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

function HowItWorks({ organizer }: { organizer: string | null }) {
  const who = organizer ?? "The organizer";
  const steps = [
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
        <div className="mx-auto flex max-w-2xl items-center justify-between px-4 py-3">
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

function JoinForm({ token, onJoined }: {
  token: string;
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
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <>See the plan <ArrowRight className="w-4 h-4" /></>}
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
