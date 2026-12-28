import { useEffect, useState, type CSSProperties } from "react";
import { useParams } from "react-router-dom";
import { Lock } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { ItineraryOutput } from "@/components/ItineraryOutput";
import { ItinerarySwitcher } from "@/components/ItinerarySwitcher";
import { TripCompare } from "@/components/TripCompare";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { isShareToken, normalizeSharedTrip, type SharedTrip as SharedTripData } from "@/lib/share";
import type { ItineraryVariant } from "@/pages/Index";

type LoadState =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "error" }
  | { status: "ready"; trip: SharedTripData };

// A trip someone shared. Works signed in or out, and shows exactly what the
// sharer can see: the content comes from their saved trip, which only holds
// what their entitlement delivered. The viewer's own account (and credits)
// play no part — locked stays locked, unlocked stays unlocked.
export default function SharedTrip() {
  const { token } = useParams<{ token: string }>();
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [activeVariant, setActiveVariant] = useState(0);
  const [showLockedInfo, setShowLockedInfo] = useState(false);
  const [comparing, setComparing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!isShareToken(token)) { setState({ status: "missing" }); return; }
    setState({ status: "loading" });
    (async () => {
      const { data, error } = await supabase.rpc("get_shared_trip", { p_token: token });
      if (cancelled) return;
      if (error) { setState({ status: "error" }); return; }
      const trip = normalizeSharedTrip(data);
      if (!trip || trip.variants.length === 0) { setState({ status: "missing" }); return; }
      setState({ status: "ready", trip });
      setActiveVariant(0);
    })();
    return () => { cancelled = true; };
  }, [token]);

  // Shared links are private-by-obscurity: keep them out of search results.
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => { meta.remove(); };
  }, []);

  useEffect(() => {
    if (state.status !== "ready") return;
    const previous = document.title;
    document.title = `${state.trip.title} · Travellin'`;
    return () => { document.title = previous; };
  }, [state]);

  const Nav = () => (
    <div className="sticky top-0 z-30 bg-background/95 backdrop-blur-sm border-b border-border">
      <div className="container max-w-4xl mx-auto flex items-center justify-between px-4 py-3">
        <a href="/" className="flex items-center gap-2">
          <img src="/favicon.svg" alt="" className="w-5 h-5" />
          <span className="font-display text-lg leading-none">Travellin'</span>
        </a>
        <a
          href="/"
          className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
        >
          Plan your own trip
        </a>
      </div>
    </div>
  );

  if (state.status === "loading") {
    return (
      <div className="min-h-screen bg-background">
        <Nav />
        <div className="flex items-center justify-center py-32">
          <div className="w-10 h-10 rounded-full border-4 border-primary/30 border-t-primary animate-spin" />
        </div>
      </div>
    );
  }

  if (state.status !== "ready") {
    return (
      <div className="min-h-screen bg-background">
        <Nav />
        <div className="flex items-center justify-center px-4 py-32">
          <div className="text-center">
            <h1 className="mb-3 font-display text-5xl leading-none md:text-6xl">
              {state.status === "error" ? "Couldn't load this trip" : "This trip isn't shared"}
            </h1>
            <p className="mb-6 text-lg text-muted-foreground">
              {state.status === "error"
                ? "Check your connection and try again."
                : "The link may have been turned off, or the trip deleted."}
            </p>
            <a href="/" className="inline-flex min-h-11 items-center text-base underline underline-offset-4 hover:text-primary">
              Plan a trip of your own
            </a>
          </div>
        </div>
      </div>
    );
  }

  const { trip } = state;
  const current = trip.variants[Math.min(activeVariant, trip.variants.length - 1)];
  // ItinerarySwitcher is typed on the app's variant shape; the shared one is a
  // subset of it (no batch/job ids).
  const switcherVariants = trip.variants as ItineraryVariant[];

  return (
    <div className="min-h-screen bg-background">
      <Nav />
      <main className="container pb-20">
        <div className="max-w-4xl mx-auto pt-6 space-y-6">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Shared trip</p>
            <h1 className="font-display text-4xl leading-tight text-foreground md:text-5xl">{trip.title}</h1>
          </div>

          {trip.variants.length > 1 && (
            <div className="space-y-3">
              <div className="flex justify-end">
                <button
                  onClick={() => setComparing(c => !c)}
                  aria-pressed={comparing}
                  className="text-sm font-medium text-primary underline underline-offset-4 hover:text-foreground transition-colors"
                >
                  {comparing ? "Back to one trip" : "Compare side by side"}
                </button>
              </div>
              <ItinerarySwitcher
                variants={switcherVariants}
                activeIndex={activeVariant}
                onSelect={(i) => { setComparing(false); setActiveVariant(i); }}
                loadingVariants={{}}
                noneActive={comparing}
              />
            </div>
          )}

          {comparing && trip.variants.length > 1 && (
            <TripCompare
              variants={switcherVariants}
              loadingVariants={{}}
              onOpen={(i) => { setComparing(false); setActiveVariant(i); }}
              readOnly
            />
          )}

          <div
            hidden={comparing && trip.variants.length > 1}
            className="bg-card rounded-2xl shadow-medium"
            // Tucked 1px under the top bar (45px here), so nothing shows between.
            style={{ '--itinerary-sticky-top': '44px' } as CSSProperties}
          >
            <div className="px-6 pt-5 md:px-8">
              <h2 className="font-display text-2xl text-foreground leading-tight">
                {current.emoji} {current.name}
              </h2>
              {(current.structuredData?.summary?.vibeSummary || current.tagline) && (
                <p className="text-sm text-muted-foreground mt-1 leading-snug">
                  {current.structuredData?.summary?.vibeSummary || current.tagline}
                </p>
              )}
            </div>
            <div className="px-6 pb-6 pt-1 md:px-8 md:pb-8 md:pt-2">
              <ItineraryOutput
                key={current.id}
                itinerary={current.content}
                structuredData={current.structuredData}
                isLoading={false}
                tripPreferences={trip.preferences}
                readOnly
                lockedLabel="Locked on this trip"
                onUnlockRequest={() => setShowLockedInfo(true)}
              />
            </div>
          </div>
        </div>
      </main>

      <Dialog open={showLockedInfo} onOpenChange={setShowLockedInfo}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader className="text-center">
            <DialogTitle className="text-xl font-display font-normal text-foreground flex items-center justify-center gap-2">
              <Lock className="w-4 h-4" />
              Not unlocked yet
            </DialogTitle>
            <DialogDescription>
              Whoever shared this trip hasn't unlocked it in full. Once they do, this link shows every day and booking.
            </DialogDescription>
          </DialogHeader>
          <Button asChild className="w-full h-11">
            <a href="/">Plan your own trip</a>
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
