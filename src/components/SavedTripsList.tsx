import { useState, useEffect, useMemo } from "react";
import { functionHeaders, supabase } from "@/lib/supabase";
import { HomeLink } from "@/components/HomeLink";
import { ChevronLeft, Trash2, Loader2, Bookmark, BookmarkCheck, MoreHorizontal } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import type { ItineraryVariant } from "@/pages/Index";
import type { TripPreferences } from "@/components/TripInputForm";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { TripPhoto } from "@/components/TripPhoto";
import { MomentArt } from "@/components/MomentArt";
import { cachedListCover, lookUpListCovers, readListCovers } from "@/lib/listCovers";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  crewLine,
  defaultTab,
  lastOpened,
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
  saved: "Tap the bookmark on any trip to keep it here.",
  shared: "Share a trip from its page to get your crew's take on it.",
  all: "Every trip you plan shows up here, saved or not.",
};

const ago = (iso: string) => {
  const d = new Date(iso);
  // "13 hours ago", not "about 13 hours ago": the rows are short on room.
  return Number.isNaN(d.getTime()) ? "" : formatDistanceToNow(d, { addSuffix: true }).replace(/^(about|almost|over) /, "");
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
      // A trip with no photo saved shows one found for it earlier in this
      // browser, and the rest are looked up (see lib/listCovers.ts).
      const cached = readListCovers();
      const withCached = list.map(t => (t.photo ? t : { ...t, photo: cachedListCover(cached, t) }));
      setTrips(withCached);
      setTab(defaultTab(withCached));
      setLoading(false);
      const missing = withCached.filter(t => !t.photo);
      if (missing.length === 0) return;
      void functionHeaders().then(headers => lookUpListCovers(missing, headers, photos => {
        if (cancelled) return;
        setTrips(prev => prev.map(t => (!t.photo && photos.has(t.id) ? { ...t, photo: photos.get(t.id)! } : t)));
      }));
    });
    return () => { cancelled = true; };
  }, []);

  const counts = useMemo(() => tabCounts(trips), [trips]);
  const { main, history } = useMemo(() => sectionsFor(trips, tab), [trips, tab]);

  const handleOpen = async (trip: TripSummary) => {
    if (opening) return;
    setOpening(trip.id);
    // Stamp the open for "Last opened". Fire and forget: without the
    // trip-history migration there is no column, and the trip opens anyway.
    void supabase.from("saved_trips").update({ opened_at: new Date().toISOString() }).eq("id", trip.id);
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
        <div className="container max-w-3xl mx-auto flex items-center justify-between px-4 py-3">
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
        <div className="max-w-3xl mx-auto">
          <header className="flex items-baseline justify-between gap-6 pt-10 md:pt-14">
            <h1 className="font-display text-5xl leading-none text-foreground md:text-6xl">Your trips</h1>
            <HomeLink
              onNavigate={onHome}
              className="shrink-0 text-sm font-medium text-primary underline underline-offset-4 hover:text-foreground transition-colors"
            >
              Plan a new trip
            </HomeLink>
          </header>

          {/* Tabs: plain words on a rule; the open one is ink, underlined */}
          {!loading && trips.length > 0 && (
            <div role="tablist" aria-label="Which trips" className="mt-8 flex gap-7 border-b border-border">
              {TABS.map(t => (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={tab === t.id}
                  onClick={() => setTab(t.id)}
                  className={cn(
                    "-mb-px min-h-11 border-b-2 text-[15px] transition-colors",
                    tab === t.id
                      ? "border-foreground font-medium text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t.label}
                  <span className="ml-1.5 tabular-nums text-muted-foreground">{counts[t.id]}</span>
                </button>
              ))}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-24">
              <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            </div>
          ) : trips.length === 0 || empty ? (
            <p className="py-16 text-[15px] text-muted-foreground">
              {trips.length === 0 ? "Every trip you plan shows up here, saved or not." : EMPTY[tab]}
            </p>
          ) : (
            <>
              {main.length > 0 && (
                <ul>
                  {main.map(trip => (
                    <TripRow
                      key={trip.id}
                      trip={trip}
                      busy={busy === trip.id}
                      opening={opening === trip.id}
                      onOpen={() => handleOpen(trip)}
                      onToggleSaved={() => handleToggleSaved(trip)}
                      onDelete={() => handleDelete(trip)}
                    />
                  ))}
                </ul>
              )}

              {history.length > 0 && (
                <section aria-labelledby="trip-history" className="mt-14">
                  <h2 id="trip-history" className="font-body text-sm text-muted-foreground">
                    History <span className="text-muted-foreground/70">· planned, not saved</span>
                  </h2>
                  <ul className="mt-2 border-t border-border">
                    {history.map(trip => (
                      <TripRow
                        key={trip.id}
                        trip={trip}
                        quiet
                        busy={busy === trip.id}
                        opening={opening === trip.id}
                        onOpen={() => handleOpen(trip)}
                        onToggleSaved={() => handleToggleSaved(trip)}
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

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// The row opens with one button whose ::after covers the whole row; the
// bookmark and the menu sit above it (z-10) as their own targets.
const STRETCH = "after:absolute after:inset-0 after:content-[''] focus-visible:outline-none";

interface TripRowProps {
  trip: TripSummary;
  /** A history row: smaller, in the body face. */
  quiet?: boolean;
  busy: boolean;
  opening: boolean;
  onOpen: () => void;
  onToggleSaved: () => void;
  onDelete: () => void;
}

/**
 * One trip as a line of type: the place, then the dates and options, and for
 * a shared trip who it went to and how it's going. The bookmark shows when the
 * trip is saved (or on hover, to save it); delete waits in the menu.
 */
function TripRow({ trip, quiet, busy, opening, onOpen, onToggleSaved, onDelete }: TripRowProps) {
  const crew = crewLine(trip);
  const opened = ago(lastOpened(trip));
  const meta = [trip.when, trip.themes.length ? plural(trip.themes.length, "option") : "", opened ? `last opened ${opened}` : ""]
    .filter(Boolean)
    .join("  ·  ");
  const thumb = quiet ? "h-11 w-11 rounded-md" : "h-12 w-12 rounded-lg sm:h-16 sm:w-16";
  return (
    <li className={cn(
      "group relative isolate flex gap-3 sm:gap-4 border-b border-border transition-colors has-[:focus-visible]:bg-accent/40",
      quiet ? "items-center py-3" : "items-start py-5",
    )}>
      <TripPhoto
        photo={trip.photo}
        alt=""
        width={400}
        credit={false}
        className={cn("shrink-0", thumb, !quiet && "mt-1")}
        fallback={<MomentArt title={trip.themes[0]?.name ?? trip.place} size="sm" className={cn("shrink-0", thumb, !quiet && "mt-1")} />}
      />
      <div className="min-w-0 flex-1">
        <p className={cn(quiet ? "text-[15px] text-foreground" : "font-display text-[28px] leading-tight text-foreground")}>
          <button
            onClick={onOpen}
            disabled={opening}
            className={cn("text-left decoration-1 underline-offset-4 group-hover:underline", STRETCH)}
          >
            {trip.place}
          </button>
          {opening && <Loader2 className="ml-2 inline h-3.5 w-3.5 animate-spin text-muted-foreground" />}
        </p>
        {meta && <p className={cn("text-muted-foreground", quiet ? "mt-0.5 text-[13px]" : "mt-1 text-sm")}>{meta}</p>}
        {crew && (
          <p className="mt-1.5 flex items-start gap-2 text-sm leading-snug">
            <span
              aria-hidden
              className={cn(
                "mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full",
                crew.complete ? "bg-success" : crew.live ? "bg-marigold" : "bg-muted-foreground/40",
              )}
            />
            <span className="min-w-0 text-foreground">
              {crew.headline}
              <span className={cn(crew.complete ? "text-success" : "text-muted-foreground")}> · {crew.detail}</span>
            </span>
          </p>
        )}
      </div>

      <div className="relative z-10 flex shrink-0 items-center">
        <button
          onClick={onToggleSaved}
          disabled={busy}
          aria-pressed={trip.saved}
          aria-label={trip.saved ? "Remove from saved" : "Save trip"}
          title={trip.saved ? "Remove from saved" : "Save trip"}
          className={cn(
            "flex h-11 w-10 items-center justify-center rounded-lg transition-all hover:bg-accent",
            trip.saved
              ? "text-foreground"
              : "text-muted-foreground hover:text-foreground md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100",
          )}
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : trip.saved ? <BookmarkCheck className="h-4 w-4" /> : <Bookmark className="h-4 w-4" />}
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="More"
            className="flex h-11 w-8 items-center justify-center rounded-lg text-muted-foreground transition-all hover:bg-accent hover:text-foreground md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
          >
            <MoreHorizontal className="h-4 w-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onDelete} className="cursor-pointer text-destructive">
              <Trash2 className="mr-2 h-4 w-4" />
              Delete trip
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}
