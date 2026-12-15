import { useState, useEffect, useMemo } from "react";
import { supabase } from "@/lib/supabase";
import { HomeLink } from "@/components/HomeLink";
import { ChevronLeft, Trash2, Loader2, Bookmark, BookmarkCheck, BookmarkX, Users, History } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import type { ItineraryVariant } from "@/pages/Index";
import type { TripPreferences } from "@/components/TripInputForm";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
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

const EMPTY: Record<TripTab, string> = {
  saved: "Nothing saved yet. Tap Save on a trip to keep it here.",
  shared: "Nothing shared yet. Share a trip to get your crew's take on it.",
  all: "Trips you make show up here, saved or not.",
};

const ago = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : formatDistanceToNow(d, { addSuffix: true });
};

const themeLine = (trip: TripSummary) =>
  trip.themes.map(t => (t.emoji ? `${t.emoji} ${t.name}` : t.name)).join("  ·  ");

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
      themes: r.variants,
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
        <div className="container max-w-4xl mx-auto flex items-center justify-between px-4 py-3">
          <button
            onClick={onBack}
            className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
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

      <main className="container pb-20">
        <div className="max-w-4xl mx-auto pt-8 space-y-6">
          <h1 className="font-display text-5xl leading-none text-foreground md:text-6xl">Your trips</h1>

          {!loading && trips.length > 0 && (
            <div role="tablist" aria-label="Which trips" className="flex flex-wrap gap-2">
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
            <div className="flex items-center justify-center py-20">
              <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
            </div>
          ) : trips.length === 0 || empty ? (
            <div className="text-center py-20 space-y-3">
              <BookmarkX className="w-10 h-10 text-muted-foreground/30 mx-auto" />
              <p className="text-sm text-muted-foreground">
                {trips.length === 0 ? "Plan a trip and it shows up here" : EMPTY[tab]}
              </p>
            </div>
          ) : (
            <>
              {main.length > 0 && (
                <div className="space-y-3">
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
                <section aria-labelledby="trip-history" className={cn(main.length > 0 && "pt-6")}>
                  <div className="flex items-baseline justify-between gap-4 border-b border-border pb-2">
                    <h2 id="trip-history" className="flex items-center gap-2 font-body text-sm font-medium text-muted-foreground">
                      <History className="w-4 h-4" />
                      History
                    </h2>
                    <p className="text-xs text-muted-foreground">Trips you made but didn't save</p>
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
            </>
          )}
        </div>
      </main>
    </div>
  );
}

interface RowProps {
  trip: TripSummary;
  busy: boolean;
  opening: boolean;
  onOpen: () => void;
  onDelete: () => void;
}

function TripCard({ trip, busy, opening, onOpen, onToggleSaved, onDelete }: RowProps & { onToggleSaved: () => void }) {
  const crew = crewLine(trip);
  return (
    <div className="group relative bg-card rounded-2xl border border-border hover:border-foreground focus-within:border-foreground transition-colors">
      <button onClick={onOpen} disabled={opening} className="w-full text-left p-5 rounded-2xl">
        {/* Only the title runs under the corner buttons' room; the rest uses the full width. */}
        <p className="font-display text-2xl text-foreground leading-snug pr-24">{trip.title}</p>
        {trip.themes.length > 0 && (
          <p className="text-xs text-muted-foreground mt-1.5 leading-relaxed line-clamp-1">{themeLine(trip)}</p>
        )}
        {crew && (
          <div className="mt-3 flex items-start gap-3">
            {trip.people.length > 0 ? <Faces people={trip.people} /> : <Users className="w-4 h-4 mt-1 shrink-0 text-muted-foreground" />}
            <p className="text-sm text-foreground leading-snug min-w-0 pt-1">
              <span className="font-medium">{crew.headline}</span>
              <span className={cn("ml-1.5", crew.complete ? "text-success" : "text-muted-foreground")}>· {crew.detail}</span>
              {trip.lastReplyAt && !crew.complete && (
                <span className="hidden sm:inline text-muted-foreground"> · last reply {ago(trip.lastReplyAt)}</span>
              )}
            </p>
          </div>
        )}
        <p className="text-xs text-muted-foreground/70 mt-3 flex items-center gap-1.5">
          {opening && <Loader2 className="w-3 h-3 animate-spin" />}
          Made {ago(trip.createdAt)}
        </p>
      </button>

      <div className="absolute right-3 top-3 flex items-center gap-1">
        <button
          onClick={onToggleSaved}
          disabled={busy}
          aria-pressed={trip.saved}
          aria-label={trip.saved ? "Remove from saved" : "Save trip"}
          title={trip.saved ? "Remove from saved" : "Save trip"}
          className="p-2.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
        >
          {trip.saved ? <BookmarkCheck className="w-4 h-4 text-foreground" /> : <Bookmark className="w-4 h-4" />}
        </button>
        <button
          onClick={onDelete}
          disabled={busy}
          aria-label="Delete trip"
          title="Delete trip"
          className="p-2.5 rounded-lg text-muted-foreground md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 hover:text-destructive hover:bg-destructive-soft transition-all"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
        </button>
      </div>
    </div>
  );
}

function HistoryRow({ trip, busy, opening, onOpen, onSave, onDelete }: RowProps & { onSave: () => void }) {
  return (
    <li className="group relative border-b border-border">
      <button onClick={onOpen} disabled={opening} className="w-full text-left py-3 pr-28 min-h-11">
        <p className="text-[15px] text-foreground leading-snug flex items-center gap-2">
          {trip.title}
          {opening && <Loader2 className="w-3 h-3 animate-spin text-muted-foreground" />}
        </p>
        <p className="text-xs text-muted-foreground mt-0.5 line-clamp-1">
          {ago(trip.createdAt)}
          {trip.themes.length > 0 && <>  ·  {themeLine(trip)}</>}
        </p>
      </button>
      <div className="absolute right-0 top-1/2 -translate-y-1/2 flex items-center gap-1">
        <button
          onClick={onSave}
          disabled={busy}
          aria-label="Save trip"
          title="Save trip"
          className="p-2.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
        >
          <Bookmark className="w-4 h-4" />
        </button>
        <button
          onClick={onDelete}
          disabled={busy}
          aria-label="Delete trip"
          title="Delete trip"
          className="p-2.5 rounded-lg text-muted-foreground md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 hover:text-destructive hover:bg-destructive-soft transition-all"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
        </button>
      </div>
    </li>
  );
}

/** Who the trip went to: an ink disc for each friend who's weighed in, an outline for those who haven't yet. */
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
