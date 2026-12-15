import { useState, useEffect, useMemo } from "react";
import { supabase } from "@/lib/supabase";
import { HomeLink } from "@/components/HomeLink";
import { ChevronLeft, Trash2, Loader2, Bookmark, BookmarkCheck, Plus, Users } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import type { ItineraryVariant } from "@/pages/Index";
import type { TripPreferences } from "@/components/TripInputForm";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { TripPhoto } from "@/components/TripPhoto";
import { MomentArt } from "@/components/MomentArt";
import {
  crewLine,
  defaultTab,
  normalizeTripRow,
  sectionsFor,
  tabCounts,
  type TripSummary,
  type TripTab,
} from "@/lib/tripLibrary";

interface SavedTripsListProps {
  onBack: () => void;
  /** The logo: start a new trip from a blank form */
  onHome: () => void;
  onOpen: (variants: ItineraryVariant[], preferences: TripPreferences | null, tripId?: string, shareToken?: string | null, saved?: boolean) => void;
}

const TABS: { id: TripTab; label: string }[] = [
  { id: "saved", label: "Saved" },
  { id: "shared", label: "Shared" },
  { id: "all", label: "All" },
];

const EMPTY_TITLE: Record<TripTab, string> = {
  saved: "Nothing saved yet.",
  shared: "Nothing shared yet.",
  all: "No trips yet.",
};

const EMPTY: Record<TripTab, string> = {
  saved: "Tap the bookmark on any trip to keep it here.",
  shared: "Share a trip from its page to get your crew's take on it.",
  all: "Every trip you plan shows up here, saved or not.",
};

const ago = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : formatDistanceToNow(d, { addSuffix: true });
};

// Before the trip-history migration is applied there is no list_my_trips and no
// saved column: read the table as before, where every row was an explicit save.
async function loadTrips(): Promise<TripSummary[]> {
  const { data, error } = await supabase.rpc("list_my_trips");
  if (!error && Array.isArray(data)) {
    return data.map(normalizeTripRow).filter((t): t is TripSummary => t !== null);
  }
  const { data: rows } = await supabase
    .from("saved_trips")
    .select("id, title, variants, created_at, share_token")
    .order("created_at", { ascending: false });
  return ((rows ?? []) as unknown as { id: string; title: string; variants: unknown; created_at: string; share_token: string | null }[])
    .map(r => normalizeTripRow({
      ...r,
      saved: true,
      // The same shape list_my_trips gives each option.
      themes: (Array.isArray(r.variants) ? (r.variants as ItineraryVariant[]) : []).map(v => ({
        name: v?.name, emoji: v?.emoji, tagline: v?.tagline, cover: v?.cover,
        photo: v?.structuredData?.pictures?.moments?.[0]?.photo,
      })),
      share_status: r.share_token ? "live" : null,
    }))
    .filter((t): t is TripSummary => t !== null);
}

export function SavedTripsList({ onBack, onHome, onOpen }: SavedTripsListProps) {
  const [trips, setTrips] = useState<TripSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<TripTab>("saved");
  const [busy, setBusy] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadTrips().then(list => {
      if (cancelled) return;
      setTrips(list);
      setTab(defaultTab(list));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  const counts = useMemo(() => tabCounts(trips), [trips]);
  const { main, history } = useMemo(() => sectionsFor(trips, tab), [trips, tab]);

  const handleOpen = async (trip: TripSummary) => {
    if (opening) return;
    setOpening(trip.id);
    const { data, error } = await supabase
      .from("saved_trips")
      .select("variants, preferences")
      .eq("id", trip.id)
      .maybeSingle();
    setOpening(null);
    if (error || !data) {
      toast({ title: "Couldn't open this trip", description: "Please try again", variant: "destructive" });
      return;
    }
    const variants = Array.isArray(data.variants) ? (data.variants as unknown as ItineraryVariant[]) : [];
    onOpen(variants, (data.preferences as unknown as TripPreferences | null) ?? null, trip.id, trip.shareToken, trip.saved);
  };

  const handleToggleSaved = async (trip: TripSummary) => {
    setBusy(trip.id);
    const saved = !trip.saved;
    const { error } = await supabase.from("saved_trips").update({ saved }).eq("id", trip.id);
    setBusy(null);
    if (error) {
      toast({ title: saved ? "Couldn't save" : "Couldn't remove from saved", description: "Please try again", variant: "destructive" });
      return;
    }
    setTrips(prev => prev.map(t => (t.id === trip.id ? { ...t, saved } : t)));
  };

  const handleDelete = async (trip: TripSummary) => {
    const shared = trip.shareStatus === "live";
    if (shared && !window.confirm("Delete this trip? Its share link stops working and your crew's feedback is deleted with it.")) return;
    setBusy(trip.id);
    const { error } = await supabase.from("saved_trips").delete().eq("id", trip.id);
    setBusy(null);
    if (error) {
      toast({ title: "Couldn't delete", description: "Please try again", variant: "destructive" });
      return;
    }
    setTrips(prev => prev.filter(t => t.id !== trip.id));
  };

  const empty = main.length === 0 && history.length === 0;

  return (
    <div className="min-h-screen bg-background">
      {/* Nav */}
      <div className="sticky top-0 z-30 bg-background/95 backdrop-blur-sm border-b border-border">
        <div className="container max-w-5xl mx-auto flex items-center justify-between px-4 py-3">
          <button
            onClick={onBack}
            className="flex min-h-11 items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
            Back
          </button>
          <HomeLink onNavigate={onHome} aria-label="Travellin' home" className="flex items-center gap-2">
            <img src="/favicon.svg" alt="" className="w-5 h-5" />
            <span className="font-display text-lg leading-none">Travellin'</span>
          </HomeLink>
          <div className="w-16" />
        </div>
      </div>

      <main className="container pb-24">
        <div className="max-w-5xl mx-auto">
          {/* Title, a line on what's here, and the way to the next trip */}
          <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 border-b border-foreground pt-10 pb-6 md:pt-14">
            <div>
              <h1 className="font-display text-6xl leading-[0.95] text-foreground md:text-7xl">Your trips</h1>
              {!loading && trips.length > 0 && (
                <p className="mt-3 text-[15px] text-muted-foreground">{summaryLine(counts)}</p>
              )}
            </div>
            <HomeLink
              onNavigate={onHome}
              className="flex min-h-11 items-center gap-1.5 text-[15px] font-medium text-primary underline underline-offset-4 hover:text-foreground transition-colors"
            >
              <Plus className="w-4 h-4" />
              Plan a new trip
            </HomeLink>
          </header>

          {!loading && trips.length > 0 && (
            <div role="tablist" aria-label="Which trips" className="flex flex-wrap gap-2 pt-6">
              {TABS.map(t => (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={tab === t.id}
                  onClick={() => setTab(t.id)}
                  className={cn(
                    "min-h-11 rounded-xl border px-4 text-sm font-medium transition-colors",
                    tab === t.id
                      ? "border-foreground bg-foreground text-background"
                      : "border-input text-foreground hover:border-foreground",
                  )}
                >
                  {t.label}
                  <span className={cn("ml-1.5 tabular-nums", tab === t.id ? "text-background/70" : "text-muted-foreground")}>
                    {counts[t.id]}
                  </span>
                </button>
              ))}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-24">
              <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
            </div>
          ) : trips.length === 0 || empty ? (
            <div className="py-20 max-w-md">
              <p className="font-display text-3xl leading-tight text-foreground">
                {trips.length === 0 ? "No trips yet." : EMPTY_TITLE[tab]}
              </p>
              <p className="mt-2 text-[15px] text-muted-foreground">
                {trips.length === 0 ? "Every trip you plan shows up here, saved or not." : EMPTY[tab]}
              </p>
            </div>
          ) : (
            <div className="pt-6">
              {main.length > 0 && (
                <div className="grid gap-5 sm:grid-cols-2">
                  {main.map(trip => (
                    <TripCard
                      key={trip.id}
                      trip={trip}
                      busy={busy === trip.id}
                      opening={opening === trip.id}
                      onOpen={() => handleOpen(trip)}
                      onToggleSaved={() => handleToggleSaved(trip)}
                      onDelete={() => handleDelete(trip)}
                    />
                  ))}
                </div>
              )}

              {history.length > 0 && (
                <section aria-labelledby="trip-history" className={cn(main.length > 0 && "mt-14")}>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-foreground pb-3">
                    <h2 id="trip-history" className="font-display text-3xl leading-none text-foreground">History</h2>
                    <p className="text-sm text-muted-foreground">Trips you planned but didn't save</p>
                  </div>
                  <ul>
                    {history.map(trip => (
                      <HistoryRow
                        key={trip.id}
                        trip={trip}
                        busy={busy === trip.id}
                        opening={opening === trip.id}
                        onOpen={() => handleOpen(trip)}
                        onSave={() => handleToggleSaved(trip)}
                        onDelete={() => handleDelete(trip)}
                      />
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "6 trips planned · 3 saved · 2 shared with friends" */
function summaryLine(counts: Record<TripTab, number>): string {
  const parts = [`${plural(counts.all, "trip")} planned`];
  if (counts.saved) parts.push(`${counts.saved} saved`);
  if (counts.shared) parts.push(`${counts.shared} shared with friends`);
  return parts.join("  ·  ");
}

const optionsLine = (trip: TripSummary) => {
  const [first, ...rest] = trip.themes;
  if (!first) return "";
  const lead = first.emoji ? `${first.emoji} ${first.name}` : first.name;
  return rest.length ? `${lead}  +${plural(rest.length, "more option")}` : lead;
};

interface RowProps {
  trip: TripSummary;
  busy: boolean;
  opening: boolean;
  onOpen: () => void;
  onDelete: () => void;
}

// Each card and row opens with one button whose ::after covers the whole of
// it, so the photo and the text are one target. The bookmark, delete and the
// photographer's credit sit above that (z-10) and stay their own targets.
const STRETCH = "after:absolute after:inset-0 after:content-[''] focus-visible:outline-none";
const ABOVE_LINKS = "[&_a]:relative [&_a]:z-10";

function TripCard({ trip, busy, opening, onOpen, onToggleSaved, onDelete }: RowProps & { onToggleSaved: () => void }) {
  const crew = crewLine(trip);
  const artTitle = trip.themes[0]?.name ?? trip.place;
  return (
    <article className="group relative isolate flex flex-col overflow-hidden rounded-2xl border border-border bg-card transition-colors hover:border-foreground has-[:focus-visible]:border-foreground has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-foreground">
      <div className={ABOVE_LINKS}>
        <TripPhoto
          photo={trip.photo}
          alt={trip.place}
          width={800}
          className="aspect-[16/9] w-full"
          fallback={<MomentArt title={artTitle} place={trip.place} className="aspect-[16/9] w-full" />}
        />
      </div>

      <div className="flex flex-1 flex-col px-5 pt-4 pb-5">
        {trip.when && <p className="text-sm text-muted-foreground">{trip.when}</p>}
        <h3 className="mt-0.5 font-display text-3xl leading-[1.1] text-foreground">
          <button onClick={onOpen} disabled={opening} className={cn("text-left", STRETCH)}>
            {trip.place}
          </button>
        </h3>
        {trip.themes.length > 0 && (
          <p className="mt-2 text-sm text-muted-foreground line-clamp-1">{optionsLine(trip)}</p>
        )}

        <div className="mt-auto pt-4">
          {crew ? (
            <div className="flex items-start gap-3 border-t border-border pt-4">
              {trip.people.length > 0
                ? <Faces people={trip.people} />
                : <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent"><Users className="h-3.5 w-3.5 text-muted-foreground" /></span>}
              <div className="min-w-0 text-sm leading-snug">
                <p className="font-medium text-foreground">{crew.headline}</p>
                <p className={cn("mt-0.5 flex items-center gap-1.5", crew.complete ? "text-success" : "text-muted-foreground")}>
                  {crew.live && !crew.complete && <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-marigold" />}
                  <span>
                    {crew.detail}
                    {trip.lastReplyAt && !crew.complete && <> · last reply {ago(trip.lastReplyAt)}</>}
                  </span>
                </p>
              </div>
            </div>
          ) : (
            <p className="border-t border-border pt-4 text-xs text-muted-foreground">
              Planned {ago(trip.createdAt)}
            </p>
          )}
        </div>
      </div>

      {opening && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-card/60">
          <Loader2 className="h-5 w-5 animate-spin text-foreground" />
        </div>
      )}

      <div className="absolute right-3 top-3 z-10 flex items-center gap-1.5">
        <CornerButton
          onClick={onDelete}
          disabled={busy}
          label="Delete trip"
          className="md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 hover:text-destructive"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
        </CornerButton>
        <CornerButton
          onClick={onToggleSaved}
          disabled={busy}
          pressed={trip.saved}
          label={trip.saved ? "Remove from saved" : "Save trip"}
          className={trip.saved ? "bg-foreground text-background hover:bg-foreground/85" : "hover:text-foreground"}
        >
          {trip.saved ? <BookmarkCheck className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
        </CornerButton>
      </div>
    </article>
  );
}

/** A round button on the photo: paper, so it reads on any picture. */
function CornerButton({ onClick, disabled, label, pressed, className, children }: {
  onClick: () => void;
  disabled?: boolean;
  label: string;
  pressed?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      className={cn(
        "flex h-11 w-11 items-center justify-center rounded-full bg-card/95 text-muted-foreground shadow-sm backdrop-blur-sm transition-all disabled:opacity-60",
        className,
      )}
    >
      {children}
    </button>
  );
}

function HistoryRow({ trip, busy, opening, onOpen, onSave, onDelete }: RowProps & { onSave: () => void }) {
  const artTitle = trip.themes[0]?.name ?? trip.place;
  return (
    <li className="group relative isolate flex items-center gap-4 border-b border-border py-3.5 transition-colors hover:bg-accent/40 has-[:focus-visible]:bg-accent/40">
      <TripPhoto
        photo={trip.photo}
        alt=""
        width={400}
        credit={false}
        className="h-14 w-14 shrink-0 rounded-lg"
        fallback={<MomentArt title={artTitle} size="sm" className="h-14 w-14 shrink-0 rounded-lg" />}
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-medium text-foreground">
          <button onClick={onOpen} disabled={opening} className={cn("text-left", STRETCH)}>
            {trip.place}
          </button>
          {trip.when && <span className="font-normal text-muted-foreground">  ·  {trip.when}</span>}
        </p>
        <p className="mt-0.5 truncate text-[13px] text-muted-foreground">
          Planned {ago(trip.createdAt)}
          {trip.themes.length > 0 && <>  ·  {plural(trip.themes.length, "option")}</>}
        </p>
      </div>
      {opening && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />}
      <div className="relative z-10 flex shrink-0 items-center">
        <button
          onClick={onDelete}
          disabled={busy}
          aria-label="Delete trip"
          title="Delete trip"
          className="flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground transition-all md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 hover:text-destructive hover:bg-destructive-soft"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
        </button>
        <button
          onClick={onSave}
          disabled={busy}
          className="flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent"
        >
          <Bookmark className="w-4 h-4" />
          Save
        </button>
      </div>
    </li>
  );
}

/** Who the trip went to: an ink disc for each friend who's weighed in, a pale one for those who haven't yet. */
function Faces({ people }: { people: TripSummary["people"] }) {
  const shown = people.slice(0, 4);
  const extra = people.length - shown.length;
  return (
    <div className="flex shrink-0 -space-x-1.5" aria-hidden>
      {shown.map((p, i) => (
        <span
          key={`${p.name}-${i}`}
          title={`${p.name}${p.weighedIn ? " · weighed in" : " · hasn't replied"}`}
          className={cn(
            "flex h-7 w-7 items-center justify-center rounded-full border-2 border-card font-display text-sm leading-none",
            p.weighedIn ? "bg-foreground text-background" : "bg-accent text-muted-foreground",
          )}
        >
          {p.name.charAt(0).toUpperCase()}
        </span>
      ))}
      {extra > 0 && (
        <span className="flex h-7 min-w-7 items-center justify-center rounded-full border-2 border-card bg-accent px-1 text-[11px] font-medium text-muted-foreground">
          +{extra}
        </span>
      )}
    </div>
  );
}
