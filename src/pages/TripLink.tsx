import { useEffect, useState, type CSSProperties, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { ItineraryOutput } from "@/components/ItineraryOutput";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { sanitizeDeep } from "@/lib/share";
import { isRenderableItinerary } from "@/lib/itineraryEdit";
import {
  coverInfo, isFeedbackToken, isJoined, joinLink, viewLink,
  type CoverInfo, type JoinedView, type LinkView,
} from "@/lib/groupFeedback";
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
// before the server sends any of the plan, then sees it and, from M2, says
// what they think.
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

  return (
    <Shell>
      <main className="mx-auto max-w-2xl pb-20">
        {cover && <Cover cover={cover} alt={view.trip.title} />}

        <header className="px-5 pt-5 pb-4">
          <p className="text-sm text-muted-foreground">
            {organizer ? `${organizer} wants your take` : "Your crew wants your take"}
          </p>
          <h1 className="font-display text-4xl leading-tight text-foreground">{view.trip.title}</h1>
          {view.trip.dates && <p className="mt-1 text-base text-muted-foreground">{view.trip.dates}</p>}
        </header>

        {state.status === "gated" ? (
          <section className="px-5 pb-5">
            <p className="mb-4 text-base text-foreground">
              {organizer ?? "Your friend"} has a plan and wants to know what you think. Say who you are to see it.
            </p>
            <JoinForm token={token!} organizer={organizer} onJoined={joined => setState(toState(sanitizeDeep(joined)))} />
          </section>
        ) : (
          <>
            <section className="px-5 pb-5">
              <p className="text-base text-foreground">Hi {state.view.me.name}. Have a look at the plan below.</p>
            </section>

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
                />
              </div>
            </div>
          </>
        )}
      </main>
    </Shell>
  );
}

function Cover({ cover, alt }: { cover: CoverInfo; alt: string }) {
  return (
    <figure className="px-4 pt-4">
      <img
        src={cover.imageUrl}
        alt={alt}
        className="aspect-[2/1] w-full rounded-2xl object-cover bg-muted"
        referrerPolicy="no-referrer"
      />
      {cover.attributions.length > 0 && (
        <figcaption className="mt-1.5 text-xs text-muted-foreground">
          Photo:{" "}
          {cover.attributions.map((a, i) => (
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
    </figure>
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

function JoinForm({ token, organizer, onJoined }: {
  token: string;
  organizer: string | null;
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
    <form onSubmit={submit} className="space-y-3 border-t border-foreground pt-4">
      <label htmlFor="first-name" className="block text-base font-medium text-foreground">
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
        placeholder="First name"
        className="h-12 rounded-xl text-base"
      />
      <Button type="submit" disabled={!name.trim() || busy} className="h-[52px] w-full rounded-xl text-base">
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : "Let's go"}
      </Button>
      <p className="text-sm text-muted-foreground">
        {organizer ? `So ${organizer} knows who said what.` : "So the organizer knows who said what."} No account needed.
      </p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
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
