import { useEffect, useState, type ReactNode } from "react";
import { AlertCircle, ArrowRightLeft, Check, Clock, Loader2, MapPin, MoveRight, Plus, RefreshCw, Scissors, X } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { IDEA_SOURCES, REACTION_OPTIONS, REASON_OPTIONS, SENTIMENT_OPTIONS, VIBE_LABELS } from "@/lib/feedbackLabels";
import {
  crewFeedback, crewSummary, decideChange, publishRevision, reviseTheme,
  type ChangeType, type CrewFeedback as CrewFeedbackData, type CrewIdea, type CrewPerson, type CrewSummary, type Proposal,
  type ProposedChange, type Published, type VibeDirection, type VibeKey,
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

export function CrewFeedbackSheet({ open, onOpenChange, tripId, variantId, themeLabel, themeLabels, onPublished }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tripId: string;
  variantId: string;
  themeLabel: string;
  /** Every theme of the trip by id ("🌿 Slow Lisbon"), for the crew's picks. */
  themeLabels?: Record<string, string>;
  onPublished?: (published: Published) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto p-0 sm:max-w-xl">
        {open && <CrewFeedbackBody tripId={tripId} variantId={variantId} themeLabel={themeLabel} themeLabels={themeLabels} onPublished={onPublished} />}
      </SheetContent>
    </Sheet>
  );
}

export function CrewFeedbackBody({ tripId, variantId, themeLabel, themeLabels, onPublished }: {
  tripId: string;
  variantId: string;
  themeLabel: string;
  themeLabels?: Record<string, string>;
  onPublished?: (published: Published) => void;
}) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [summary, setSummary] = useState<SummaryState>({ status: "idle" });
  const [attempt, setAttempt] = useState(0);
  // undefined: the current version.
  const [version, setVersion] = useState<number | undefined>(undefined);
  const [justPublished, setJustPublished] = useState<Published | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoad({ status: "loading" });
    setSummary({ status: "idle" });
    crewFeedback(tripId, variantId, version)
      .then(data => {
        if (cancelled) return;
        setLoad({ status: "ready", data });
        if (!data.hasFeedback) return;
        // Cached summaries come straight back; a new one takes a few seconds.
        setSummary(data.summary ? { status: "ready", summary: data.summary } : { status: "loading" });
        crewSummary(tripId, variantId, version)
          .then(r => { if (!cancelled) setSummary(r.summary ? { status: "ready", summary: r.summary } : { status: "idle" }); })
          .catch(() => { if (!cancelled) setSummary(s => (s.status === "ready" ? s : { status: "error" })); });
      })
      .catch(() => { if (!cancelled) setLoad({ status: "error" }); });
    return () => { cancelled = true; };
  }, [tripId, variantId, attempt, version]);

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
          <VersionPicker data={load.data} onPick={v => { setJustPublished(null); setVersion(v); }} />
          {justPublished && <PublishedNote published={justPublished} />}
          <Counts counts={load.data.counts} />
          {(load.data.picks?.length ?? 0) > 0 && (
            <Picks picks={load.data.picks!} current={variantId} labels={themeLabels ?? {}} />
          )}
          {!load.data.hasFeedback ? (
            <p className="rounded-2xl bg-accent px-5 py-4 text-base text-foreground">
              {justPublished
                ? "Feedback on this version starts fresh. It shows up here as friends weigh in."
                : "No one has weighed in yet. Once friends open your link and add their take, it shows up here."}
            </p>
          ) : (
            <>
              <SummaryCard state={summary} onRetry={() => setAttempt(a => a + 1)} weighedIn={load.data.counts.weighedIn} />
              {load.data.version.isCurrent && (
                <Revise
                  key={load.data.version.number}
                  tripId={tripId}
                  variantId={variantId}
                  versionNumber={load.data.version.number}
                  initial={load.data.proposal}
                  onPublished={p => {
                    setJustPublished(p);
                    setVersion(undefined);
                    setAttempt(a => a + 1);
                    onPublished?.(p);
                  }}
                />
              )}
              <Tallies data={load.data} />
              {(load.data.ideas?.length ?? 0) > 0 && <Ideas ideas={load.data.ideas!} />}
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

// Whole-trip links: which option each friend would pick, across every option,
// most picked first, with the one this page is about marked.
function Picks({ picks, current, labels }: {
  picks: { variantId: string; names: string[] }[];
  current: string;
  labels: Record<string, string>;
}) {
  const sorted = [...picks].sort((a, b) => b.names.length - a.names.length);
  const total = picks.reduce((n, p) => n + p.names.length, 0);
  return (
    <section aria-label="The crew's pick">
      <SectionTitle>The crew's pick</SectionTitle>
      <ul className="space-y-2">
        {sorted.map(p => (
          <li
            key={p.variantId}
            className={cn(
              "rounded-2xl border px-4 py-3",
              p.variantId === current ? "border-foreground bg-card" : "border-border",
            )}
          >
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate text-sm font-semibold text-foreground">
                {labels[p.variantId] ?? "An option no longer in this trip"}
                {p.variantId === current && <span className="ml-1.5 font-normal text-muted-foreground">(this one)</span>}
              </span>
              <span className="shrink-0 text-sm font-semibold text-foreground">{p.names.length} of {total}</span>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">{p.names.join(", ")}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">{children}</h3>;
}

// "2 of 5" plus the names, so the organizer sees weight and who at a glance.
const Who = ({ names, of }: { names: string[]; of: number }) => (
  <span className="mt-0.5 block text-xs text-muted-foreground">
    <span className="font-semibold text-foreground/80">{names.length} of {of}</span> · {names.join(", ")}
  </span>
);

function SummaryCard({ state, onRetry, weighedIn }: { state: SummaryState; onRetry: () => void; weighedIn: number }) {
  if (state.status === "idle") return null;
  return (
    <section aria-label="AI summary" className="rounded-3xl border border-border bg-card p-5 shadow-medium">
      <p className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.14em] text-primary">
        The gist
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
      {state.status === "ready" && <SummaryContent summary={state.summary} weighedIn={weighedIn} />}
    </section>
  );
}

function Group({ title, dot, children }: { title: string; dot: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="mb-2 flex items-center gap-2 font-sans text-sm font-semibold text-foreground">
        <span aria-hidden className={`h-2 w-2 rounded-full ${dot}`} /> {title}
      </h3>
      <ul className="divide-y divide-border/60 rounded-2xl bg-muted/40">{children}</ul>
    </div>
  );
}

function SummaryContent({ summary, weighedIn }: { summary: CrewSummary; weighedIn: number }) {
  const of = Math.max(weighedIn, 1);
  return (
    <div className="space-y-5">
      <p className="font-display text-2xl leading-snug text-foreground">{summary.verdict}</p>
      {summary.change.length > 0 && (
        <Group title="Change" dot="bg-marigold">
          {summary.change.map((c, i) => (
            <li key={i} className="px-3.5 py-2.5 text-sm">
              <p className="font-semibold text-foreground">{c.what}</p>
              <p className="text-foreground/80">{c.why}</p>
              <Who names={c.who} of={of} />
            </li>
          ))}
        </Group>
      )}
      {summary.decide.length > 0 && (
        <Group title="Your call" dot="bg-primary">
          {summary.decide.map((d, i) => (
            <li key={i} className="px-3.5 py-2.5 text-sm">
              <p className="font-semibold text-foreground">{d.what}</p>
              <ul className="mt-1 space-y-1">
                {d.options.map((o, j) => (
                  <li key={j} className="text-foreground/80">
                    <span aria-hidden className="mr-1.5 text-muted-foreground">•</span>
                    {o.choice}
                    <Who names={o.who} of={of} />
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </Group>
      )}
      {summary.keep.length > 0 && (
        <Group title="Keep" dot="bg-success">
          {summary.keep.map((k, i) => (
            <li key={i} className="px-3.5 py-2.5 text-sm">
              <p className="font-semibold text-foreground">{k.what}</p>
              {k.why && <p className="text-foreground/80">{k.why}</p>}
              <Who names={k.who} of={of} />
            </li>
          ))}
        </Group>
      )}
    </div>
  );
}

function VersionPicker({ data, onPick }: { data: CrewFeedbackData; onPick: (v: number | undefined) => void }) {
  if (data.versions.length < 2) return null;
  const latest = data.versions[data.versions.length - 1].number;
  return (
    <div role="group" aria-label="Version" className="flex flex-wrap gap-2">
      {data.versions.map(v => {
        const active = v.number === data.version.number;
        return (
          <button
            key={v.number}
            type="button"
            aria-pressed={active}
            onClick={() => onPick(v.number === latest ? undefined : v.number)}
            className={cn(
              "min-h-9 rounded-full border px-3.5 text-sm font-semibold transition-colors",
              active ? "border-foreground bg-foreground text-background" : "border-border bg-card text-foreground hover:bg-muted",
            )}
          >
            v{v.number}{v.number === latest ? " · live" : ""}
          </button>
        );
      })}
    </div>
  );
}

function PublishedNote({ published }: { published: Published }) {
  const n = published.changelog.filter(c => c.change_type !== "edit").length;
  return (
    <div role="status" className="rounded-3xl bg-success/10 px-5 py-4 text-foreground">
      <p className="font-display text-xl">Version {published.versionNumber} is live</p>
      <p className="mt-1 text-sm text-foreground/80">
        {n} {n === 1 ? "change" : "changes"} went out. Everyone with your link now sees the new plan and what changed, and their feedback starts fresh.
      </p>
      {(published.bookAhead.added.length > 0 || published.bookAhead.removed.length > 0) && (
        <p className="mt-2 text-sm text-foreground/80">
          Book-ahead list updated:
          {published.bookAhead.added.map(b => <span key={b} className="block">+ {b}</span>)}
          {published.bookAhead.removed.map(b => <span key={b} className="block">− {b}, no longer needed</span>)}
        </p>
      )}
    </div>
  );
}

const CHANGE_META: Record<ChangeType, { label: string; icon: typeof Plus; tone: string }> = {
  swap: { label: "Swap", icon: ArrowRightLeft, tone: "bg-primary/10 text-primary" },
  reorder: { label: "Move", icon: MoveRight, tone: "bg-muted text-foreground" },
  cut: { label: "Cut", icon: Scissors, tone: "bg-destructive/10 text-destructive" },
  add: { label: "Add", icon: Plus, tone: "bg-success/15 text-success" },
};

type ReviseState =
  | { status: "idle"; note?: string }
  | { status: "working" }
  | { status: "error" }
  | { status: "ready"; proposal: Proposal };

function Revise({ tripId, variantId, versionNumber, initial, onPublished }: {
  tripId: string;
  variantId: string;
  versionNumber: number;
  initial: Proposal | null;
  onPublished: (p: Published) => void;
}) {
  const [state, setState] = useState<ReviseState>(initial ? { status: "ready", proposal: initial } : { status: "idle" });
  const [busy, setBusy] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);

  const start = () => {
    setState({ status: "working" });
    setPublishError(null);
    reviseTheme(tripId, variantId)
      .then(r => setState(r.proposal
        ? { status: "ready", proposal: r.proposal }
        : { status: "idle", note: "Nothing in the feedback calls for a change. The plan can stay as it is." }))
      .catch(() => setState({ status: "error" }));
  };

  const decide = (target: { changeId: string } | { all: true }, decision: "accepted" | "rejected" | null) => {
    if (state.status !== "ready") return;
    const proposal = state.proposal;
    // Show it straight away; the server's answer replaces it.
    const ids = "all" in target ? proposal.changes.map(c => c.id) : [target.changeId];
    setState({ status: "ready", proposal: { ...proposal, changes: proposal.changes.map(c => (ids.includes(c.id) ? { ...c, decision } : c)) } });
    decideChange(tripId, variantId, proposal.id, target, decision)
      .then(r => setState({ status: "ready", proposal: r.proposal }))
      .catch(() => setState({ status: "ready", proposal }));
  };

  const publish = () => {
    if (state.status !== "ready") return;
    setBusy(true);
    setPublishError(null);
    publishRevision(tripId, variantId, state.proposal.id)
      .then(onPublished)
      .catch(() => setPublishError("Couldn't publish. Try again in a moment."))
      .finally(() => setBusy(false));
  };

  return (
    <section aria-label="Revise with feedback" className="rounded-3xl border border-border bg-card p-5 shadow-medium">
      <p className="mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-primary">Version {versionNumber + 1}</p>

      {(state.status === "idle" || state.status === "error") && (
        <div className="space-y-4">
          <p className="font-display text-2xl leading-snug text-foreground">Turn this into a new version</p>
          <p className="text-sm text-foreground/80">
            Get a list of changes based on what everyone said. You pick which ones to keep, and nothing reaches your friends until you publish.
          </p>
          {state.status === "idle" && state.note && <p className="rounded-2xl bg-accent px-4 py-3 text-sm text-foreground">{state.note}</p>}
          {state.status === "error" && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground"><AlertCircle className="h-4 w-4" /> That didn't come through. Try again.</p>
          )}
          <Button size="lg" className="w-full" onClick={start}>Revise with feedback</Button>
        </div>
      )}

      {state.status === "working" && (
        <div className="space-y-2 py-2" role="status">
          <p className="flex items-center gap-2 text-base text-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Working through everyone's feedback…</p>
          <p className="text-sm text-muted-foreground">This takes about a minute. It also checks opening hours and travel time for anything new.</p>
        </div>
      )}

      {state.status === "ready" && (() => {
        const { changes } = state.proposal;
        const accepted = changes.filter(c => c.decision === "accepted").length;
        const undecided = changes.filter(c => !c.decision).length;
        return (
          <div className="space-y-4">
            <div className="flex items-end justify-between gap-3">
              <p className="font-display text-2xl leading-snug text-foreground">
                {changes.length} suggested {changes.length === 1 ? "change" : "changes"}
              </p>
              {undecided > 0 && (
                <button type="button" onClick={() => decide({ all: true }, "accepted")} className="min-h-9 text-sm font-semibold text-primary underline-offset-4 hover:underline">
                  Accept all
                </button>
              )}
            </div>
            <ul className="space-y-3">
              {changes.map(c => (
                <ChangeCard key={c.id} change={c} onDecide={d => decide({ changeId: c.id }, d)} />
              ))}
            </ul>
            {publishError && <p className="text-sm text-destructive">{publishError}</p>}
            <Button size="lg" className="w-full" disabled={!accepted || busy} onClick={publish}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {accepted ? `Publish version ${versionNumber + 1} with ${accepted} ${accepted === 1 ? "change" : "changes"}` : "Accept a change to publish"}
            </Button>
            <p className="text-center text-xs text-muted-foreground">
              Friends see what changed and why, with counts, never names.{" "}
              <button type="button" onClick={start} className="underline underline-offset-4 hover:text-primary">Start over</button>
            </p>
          </div>
        );
      })()}
    </section>
  );
}

function ChangeCard({ change: c, onDecide }: { change: ProposedChange; onDecide: (d: "accepted" | "rejected" | null) => void }) {
  const meta = CHANGE_META[c.type];
  const Icon = meta.icon;
  return (
    <li className={cn(
      "rounded-2xl border p-4 transition-colors",
      c.decision === "accepted" ? "border-success/60 bg-success/5" : c.decision === "rejected" ? "border-border bg-muted/30 opacity-70" : "border-border bg-background",
    )}>
      <div className="flex items-start gap-3">
        <span className={cn("mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold", meta.tone)}>
          <Icon aria-hidden className="h-3 w-3" /> {meta.label}
        </span>
        <p className={cn("text-base font-semibold text-foreground", c.decision === "rejected" && "line-through decoration-muted-foreground/60")}>{c.summary}</p>
      </div>
      <p className="mt-2 text-sm text-foreground/85">{c.reason}</p>
      {c.newStop && <p className="mt-1 text-sm text-muted-foreground">{c.newStop.name}: {c.newStop.description}</p>}

      {c.flags.length > 0 && (
        <ul className="mt-3 space-y-1">
          {c.flags.map((f, i) => (
            <li key={i} className={cn("flex items-start gap-1.5 text-xs", f.kind === "unverified" ? "text-muted-foreground" : "text-amber-700 dark:text-amber-400")}>
              {f.kind === "travel" ? <MapPin aria-hidden className="mt-0.5 h-3 w-3 shrink-0" /> : <Clock aria-hidden className="mt-0.5 h-3 w-3 shrink-0" />}
              {f.text}
            </li>
          ))}
        </ul>
      )}
      {(c.bookAhead.add.length > 0 || c.bookAhead.remove.length > 0) && (
        <p className="mt-2 text-xs text-muted-foreground">
          Book-ahead:{" "}
          {[...c.bookAhead.add.map(b => `adds ${b.item}`), ...c.bookAhead.remove.map(b => `drops ${b}`)].join("; ")}
        </p>
      )}
      <details className="mt-2 text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none py-1 hover:text-foreground">Based on</summary>
        <ul className="mt-1 space-y-1">
          {c.refs.map(r => (
            <li key={r.key}>
              {r.label} <span className="font-semibold text-foreground/80">· {r.names.join(", ")}</span>
            </li>
          ))}
        </ul>
      </details>
      <div role="group" aria-label={`Decide: ${c.summary}`} className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          aria-pressed={c.decision === "accepted"}
          onClick={() => onDecide(c.decision === "accepted" ? null : "accepted")}
          className={cn(
            "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl text-sm font-semibold transition-colors",
            c.decision === "accepted" ? "bg-success text-white" : "bg-muted text-foreground hover:bg-muted/70",
          )}
        >
          <Check aria-hidden className="h-4 w-4" /> Accept
        </button>
        <button
          type="button"
          aria-pressed={c.decision === "rejected"}
          onClick={() => onDecide(c.decision === "rejected" ? null : "rejected")}
          className={cn(
            "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl text-sm font-semibold transition-colors",
            c.decision === "rejected" ? "bg-foreground text-background" : "bg-muted text-foreground hover:bg-muted/70",
          )}
        >
          <X aria-hidden className="h-4 w-4" /> Skip
        </button>
      </div>
    </li>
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

// Ideas friends sent, grouped by place (and the stop they'd replace), so two
// people sending the same spot read as one idea with two backers.
function Ideas({ ideas }: { ideas: CrewIdea[] }) {
  const groups = new Map<string, CrewIdea[]>();
  for (const i of ideas) {
    const key = `${(i.place?.name ?? i.label).toLowerCase()}|${i.stop?.id ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  }
  return (
    <section>
      <SectionTitle>Ideas from the group</SectionTitle>
      <ul className="divide-y divide-border rounded-2xl border border-border">
        {[...groups.values()].map(group => {
          const first = group[0];
          const thumb = group.find(i => i.thumbnailUrl)?.thumbnailUrl ?? null;
          const where = first.stop
            ? `Instead of ${first.stop.name ?? "a stop"}${first.stop.dayNumber ? ` · Day ${first.stop.dayNumber}` : ""}`
            : "For the trip";
          return (
            <li key={first.id} className="flex gap-3 px-4 py-3">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-muted text-lg" aria-hidden>
                {thumb ? <img src={thumb} alt="" className="h-full w-full object-cover" /> : IDEA_SOURCES[first.source].emoji}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-foreground">
                  {first.status === "pending" && first.source !== "place" ? IDEA_SOURCES[first.source].reading : first.place?.name ?? first.label}
                </p>
                <p className="text-xs text-muted-foreground">
                  {where}{first.summary ? ` · ${first.summary}` : ""}
                </p>
                <ul className="mt-1.5 space-y-1">
                  {group.map(i => (
                    <li key={i.id} className="text-xs text-foreground">
                      <span className="font-semibold">{i.by}</span>
                      <span className="text-muted-foreground"> · </span>
                      {i.url && /^https?:\/\//.test(i.url)
                        ? <a href={i.url} target="_blank" rel="noopener noreferrer nofollow" className="underline underline-offset-2">{IDEA_SOURCES[i.source].name}</a>
                        : <span className="text-muted-foreground">typed it in</span>}
                      {i.status === "error" && <span className="text-muted-foreground"> (couldn't read it)</span>}
                      {i.note && <span className="block italic text-muted-foreground">"{i.note}"</span>}
                    </li>
                  ))}
                </ul>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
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
