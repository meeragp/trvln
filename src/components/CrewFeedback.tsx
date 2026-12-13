import { useEffect, useState, type ReactNode } from "react";
import { AlertCircle, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { REACTION_OPTIONS, REASON_OPTIONS, SENTIMENT_OPTIONS, VIBE_LABELS } from "@/lib/feedbackLabels";
import {
  crewFeedback, crewSummary,
  type CrewFeedback as CrewFeedbackData, type CrewPerson, type CrewSummary, type VibeDirection, type VibeKey,
} from "@/lib/groupFeedback";

// The organizer's view of what the group said about one shared theme: who has
// opened it and weighed in, an AI summary, the tallies, and every person's
// feedback under their name. Only the trip's owner can load it (the server
// checks); friends never see any of this.

type Load =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; data: CrewFeedbackData };

type SummaryState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; summary: CrewSummary };

export function CrewFeedbackSheet({ open, onOpenChange, tripId, variantId, themeLabel }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tripId: string;
  variantId: string;
  themeLabel: string;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto p-0 sm:max-w-xl">
        {open && <CrewFeedbackBody tripId={tripId} variantId={variantId} themeLabel={themeLabel} />}
      </SheetContent>
    </Sheet>
  );
}

export function CrewFeedbackBody({ tripId, variantId, themeLabel }: { tripId: string; variantId: string; themeLabel: string }) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [summary, setSummary] = useState<SummaryState>({ status: "idle" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoad({ status: "loading" });
    setSummary({ status: "idle" });
    crewFeedback(tripId, variantId)
      .then(data => {
        if (cancelled) return;
        setLoad({ status: "ready", data });
        if (!data.hasFeedback) return;
        // Cached summaries come straight back; a new one takes a few seconds.
        setSummary(data.summary ? { status: "ready", summary: data.summary } : { status: "loading" });
        crewSummary(tripId, variantId)
          .then(r => { if (!cancelled) setSummary(r.summary ? { status: "ready", summary: r.summary } : { status: "idle" }); })
          .catch(() => { if (!cancelled) setSummary(s => (s.status === "ready" ? s : { status: "error" })); });
      })
      .catch(() => { if (!cancelled) setLoad({ status: "error" }); });
    return () => { cancelled = true; };
  }, [tripId, variantId, attempt]);

  return (
    <div className="pb-10">
      <SheetHeader className="space-y-1 border-b border-border px-6 pt-6 pb-5 text-left">
        <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">{themeLabel}</p>
        <SheetTitle className="font-display text-3xl font-normal leading-tight">The crew's take</SheetTitle>
        <SheetDescription>
          {load.status === "ready"
            ? `Version ${load.data.version.number}. Only you can see this page, names included.`
            : "Only you can see this page, names included."}
        </SheetDescription>
      </SheetHeader>

      {load.status === "loading" && (
        <div className="flex justify-center py-20"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      )}
      {load.status === "error" && (
        <div className="px-6 py-16 text-center">
          <p className="mb-4 text-base text-foreground">Couldn't load the feedback.</p>
          <Button variant="outline" onClick={() => setAttempt(a => a + 1)}>Try again</Button>
        </div>
      )}
      {load.status === "ready" && (
        <div className="space-y-8 px-6 pt-6">
          <Counts counts={load.data.counts} />
          {!load.data.hasFeedback ? (
            <p className="rounded-2xl bg-accent px-5 py-4 text-base text-foreground">
              No one has weighed in yet. Once friends open your link and add their take, it shows up here.
            </p>
          ) : (
            <>
              <SummaryCard state={summary} onRetry={() => setAttempt(a => a + 1)} />
              <Tallies data={load.data} />
            </>
          )}
          {load.data.people.length > 0 && <People people={load.data.people} />}
        </div>
      )}
    </div>
  );
}

function Counts({ counts }: { counts: CrewFeedbackData["counts"] }) {
  const tiles = [
    { label: "Opened the link", value: counts.opened },
    { label: "Joined", value: counts.joined },
    { label: "Weighed in", value: counts.weighedIn },
  ];
  return (
    <dl className="grid grid-cols-3 gap-2">
      {tiles.map(t => (
        <div key={t.label} className="rounded-2xl bg-muted/50 px-3 py-3">
          <dd className="font-display text-3xl leading-none text-foreground">{t.value}</dd>
          <dt className="mt-1.5 text-xs text-muted-foreground">{t.label}</dt>
        </div>
      ))}
    </dl>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">{children}</h3>;
}

const Who = ({ names }: { names: string[] }) =>
  names.length ? <span className="text-muted-foreground"> · {names.join(", ")}</span> : null;

function SummaryCard({ state, onRetry }: { state: SummaryState; onRetry: () => void }) {
  if (state.status === "idle") return null;
  return (
    <section aria-label="AI summary" className="rounded-3xl border border-border bg-card p-5 shadow-medium">
      <p className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.14em] text-primary">
        <Sparkles className="h-3.5 w-3.5" /> Summary
      </p>
      {state.status === "loading" && (
        <p className="flex items-center gap-2 text-base text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Reading everyone's feedback…
        </p>
      )}
      {state.status === "error" && (
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <AlertCircle className="h-4 w-4" /> The summary didn't come through.
          </p>
          <Button size="sm" variant="outline" onClick={onRetry} className="gap-1.5"><RefreshCw className="h-3.5 w-3.5" /> Retry</Button>
        </div>
      )}
      {state.status === "ready" && <SummaryContent summary={state.summary} />}
    </section>
  );
}

function SummaryContent({ summary }: { summary: CrewSummary }) {
  return (
    <div className="space-y-5">
      <p className="font-display text-2xl leading-snug text-foreground">{summary.headline}</p>
      {summary.agreements.length > 0 && (
        <div>
          <SectionTitle>Where you agree</SectionTitle>
          <ul className="space-y-2">
            {summary.agreements.map((a, i) => (
              <li key={i} className="flex gap-2.5 text-sm text-foreground">
                <span aria-hidden className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-success" />
                <span>{a.point}<Who names={a.who} /></span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {summary.disagreements.length > 0 && (
        <div>
          <SectionTitle>Where you're split</SectionTitle>
          <ul className="space-y-3">
            {summary.disagreements.map((d, i) => (
              <li key={i} className="rounded-2xl bg-muted/40 p-3">
                <p className="text-sm font-semibold text-foreground">{d.topic}</p>
                <ul className="mt-1.5 space-y-1">
                  {d.sides.map((side, j) => (
                    <li key={j} className="text-sm text-foreground">
                      <span aria-hidden className="mr-1.5 text-muted-foreground">{j === 0 ? "↗" : "↘"}</span>
                      {side.view}<Who names={side.who} />
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>
      )}
      {summary.unresolved.length > 0 && (
        <div>
          <SectionTitle>Still open</SectionTitle>
          <ul className="space-y-2">
            {summary.unresolved.map((u, i) => (
              <li key={i} className="flex gap-2.5 text-sm text-foreground">
                <span aria-hidden className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-marigold" />
                <span>{u.point}<Who names={u.who} /></span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

const directionLabel = (key: VibeKey, d: VibeDirection) =>
  VIBE_LABELS[key].scale[d === "less" ? 0 : d === "just_right" ? 1 : 2];

function Tallies({ data }: { data: CrewFeedbackData }) {
  const { sentiments, vibes, stops } = data.tallies;
  const answeredVibes = vibes.filter(v => v.more + v.just_right + v.less > 0);
  return (
    <>
      <section>
        <SectionTitle>Overall</SectionTitle>
        <div className="flex flex-wrap gap-2">
          {SENTIMENT_OPTIONS.map(o => (
            <span key={o.value} className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3.5 py-2 text-sm font-semibold text-foreground">
              <span aria-hidden>{o.emoji}</span>{o.label}
              <span className="ml-0.5 rounded-full bg-muted px-2 text-xs">{sentiments[o.value]}</span>
            </span>
          ))}
        </div>
      </section>

      {answeredVibes.length > 0 && (
        <section>
          <SectionTitle>Vibe check</SectionTitle>
          <ul className="space-y-3">
            {answeredVibes.map(v => (
              <li key={v.key}>
                <p className="text-sm font-semibold text-foreground">
                  <span aria-hidden className="mr-1.5">{VIBE_LABELS[v.key].emoji}</span>{VIBE_LABELS[v.key].label}
                </p>
                <div className="mt-1.5 grid grid-cols-3 gap-1.5">
                  {(["less", "just_right", "more"] as const).map(d => (
                    <div
                      key={d}
                      className={cn(
                        "rounded-xl px-2 py-1.5 text-center text-xs",
                        v[d] === Math.max(v.less, v.just_right, v.more) && v[d] > 0 ? "bg-foreground text-background" : "bg-muted/50 text-muted-foreground",
                      )}
                    >
                      <span className="block text-base font-semibold">{v[d]}</span>
                      {directionLabel(v.key, d)}
                    </div>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {stops.length > 0 && (
        <section>
          <SectionTitle>Stops people reacted to</SectionTitle>
          <ul className="divide-y divide-border rounded-2xl border border-border">
            {stops.map(s => (
              <li key={s.stopId} className="px-4 py-3">
                <p className="text-sm font-semibold text-foreground">
                  {s.name} <span className="font-normal text-muted-foreground">· Day {s.dayNumber}</span>
                </p>
                <div className="mt-1 space-y-0.5 text-sm">
                  {s.love.length > 0 && <p>😍 {s.love.join(", ")}</p>}
                  {s.fine.length > 0 && <p>👌 {s.fine.join(", ")}</p>}
                  {s.notForMe.length > 0 && <p className="text-destructive">🙅 {s.notForMe.join(", ")}</p>}
                </div>
                {Object.keys(s.reasons).length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {REASON_OPTIONS.filter(r => s.reasons[r.value]).map(r => (
                      <span key={r.value} className="rounded-full bg-destructive-soft px-2.5 py-0.5 text-xs font-medium text-destructive">
                        {r.label} · {s.reasons[r.value]}
                      </span>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function personStatus(p: CrewPerson) {
  if (p.overall) return { label: "Weighed in", tone: "bg-success-soft text-success" };
  if (p.openedThisTheme) return { label: "Opened, no take yet", tone: "bg-warning-soft text-warning" };
  return { label: "Hasn't opened this theme", tone: "bg-muted text-muted-foreground" };
}

function People({ people }: { people: CrewPerson[] }) {
  // Who weighed in first, then who opened it, then the rest.
  const rank = (p: CrewPerson) => (p.overall ? 0 : p.openedThisTheme ? 1 : 2);
  const sorted = [...people].sort((a, b) => rank(a) - rank(b));
  return (
    <section>
      <SectionTitle>Everyone</SectionTitle>
      <ul className="space-y-3">
        {sorted.map((p, i) => {
          const status = personStatus(p);
          const take = SENTIMENT_OPTIONS.find(o => o.value === p.overall?.sentiment);
          const vibes = (Object.entries(p.vibes) as [VibeKey, VibeDirection][]);
          return (
            <li key={i} className="rounded-2xl border border-border bg-card p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="flex items-center gap-2.5 text-base font-semibold text-foreground">
                  <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-full bg-marigold text-xs font-bold">
                    {p.name.slice(0, 1).toUpperCase()}
                  </span>
                  {p.name}
                </p>
                <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold", status.tone)}>{status.label}</span>
              </div>
              {take && (
                <p className="mt-3 text-sm text-foreground">
                  <span aria-hidden className="mr-1">{take.emoji}</span><span className="font-semibold">{take.label}</span>
                  {p.overall?.note && <span className="mt-1 block rounded-xl bg-muted/40 px-3 py-2 italic">"{p.overall.note}"</span>}
                </p>
              )}
              {vibes.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {vibes.map(([k, d]) => (
                    <span key={k} className="rounded-full bg-accent px-2.5 py-1 text-xs font-medium text-foreground">
                      {VIBE_LABELS[k].emoji} {VIBE_LABELS[k].label}: {directionLabel(k, d)}
                    </span>
                  ))}
                </div>
              )}
              {p.stops.length > 0 && (
                <ul className="mt-3 space-y-1.5">
                  {p.stops.map(r => {
                    const reaction = REACTION_OPTIONS.find(o => o.value === r.reaction);
                    const reasons = REASON_OPTIONS.filter(o => r.reasons.includes(o.value)).map(o => o.label.toLowerCase());
                    return (
                      <li key={r.stopId} className="text-sm text-foreground">
                        <span aria-hidden className="mr-1">{reaction?.emoji}</span>
                        <span className="font-medium">{r.name}</span>
                        <span className="text-muted-foreground"> · Day {r.dayNumber} · {reaction?.label}{reasons.length ? ` (${reasons.join(", ")})` : ""}</span>
                        {r.note && <span className="block pl-6 italic text-muted-foreground">"{r.note}"</span>}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
