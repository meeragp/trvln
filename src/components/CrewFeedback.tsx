import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle, ArrowRight, ArrowRightLeft, Bookmark, Check, ChevronDown, Clock, Copy, Loader2, Lock, MapPin, MoveRight, Pencil, Plus,
  RefreshCw, Scissors, Sparkles, Users, X,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { IDEA_SOURCES, REACTION_OPTIONS, REASON_OPTIONS, SENTIMENT_OPTIONS, VIBE_LABELS } from "@/lib/feedbackLabels";
import {
  crewFeedback, crewSummary, decideChange, feedbackUrlFor, publishRevision, reviseTheme,
  type ChangeType, type ChangelogEntry, type CrewFeedback as CrewFeedbackData, type CrewIdea, type CrewPerson, type CrewSummary,
  type Proposal, type ProposedChange, type Published, type VibeDirection, type VibeKey,
} from "@/lib/groupFeedback";

// The organizer's view of what the group said about one shared theme. Only
// the trip's owner can load it (the server checks); friends never see any of
// this.
//
// It leads with the one thing to do next: read the gist and turn it into a
// new version, review the suggested changes, or wait for the crew. Everything
// else people said, stop by stop and person by person, sits on its own tab.

type Load =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; data: CrewFeedbackData };

type SummaryState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; summary: CrewSummary };

type ReviseState =
  | { status: "idle"; note?: string }
  | { status: "working" }
  | { status: "error" }
  | { status: "ready"; proposal: Proposal };

type Tab = "overview" | "all";

export function CrewFeedbackDialog({ open, onOpenChange, tripId, variantId, themeLabel, themeLabels, onPublished }: {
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[100dvh] max-h-[100dvh] w-full max-w-none flex-col gap-0 overflow-hidden border-0 bg-background p-0 sm:h-[min(90vh,880px)] sm:max-w-5xl sm:rounded-3xl sm:border">
        {open && (
          <CrewFeedbackBody
            tripId={tripId}
            variantId={variantId}
            themeLabel={themeLabel}
            themeLabels={themeLabels}
            onPublished={onPublished}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export function CrewFeedbackBody({ tripId, variantId, themeLabel, themeLabels, onPublished, onClose }: {
  tripId: string;
  variantId: string;
  themeLabel: string;
  themeLabels?: Record<string, string>;
  onPublished?: (published: Published) => void;
  onClose?: () => void;
}) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [summary, setSummary] = useState<SummaryState>({ status: "idle" });
  const [revise, setRevise] = useState<ReviseState>({ status: "idle" });
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // undefined: the current version.
  const [version, setVersion] = useState<number | undefined>(undefined);
  const [justPublished, setJustPublished] = useState<Published | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  // After a publish the success screen stays up while the new version loads.
  const quiet = useRef(false);

  useEffect(() => {
    let cancelled = false;
    if (!quiet.current) setLoad({ status: "loading" });
    quiet.current = false;
    setSummary({ status: "idle" });
    crewFeedback(tripId, variantId, version)
      .then(data => {
        if (cancelled) return;
        setLoad({ status: "ready", data });
        // A pending proposal comes back with the version it's for.
        setRevise(data.proposal ? { status: "ready", proposal: data.proposal } : { status: "idle" });
        setPublishError(null);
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

  const pickVersion = (v: number | undefined) => {
    setJustPublished(null);
    setTab("overview");
    setVersion(v);
  };

  const startRevision = () => {
    setRevise({ status: "working" });
    setPublishError(null);
    reviseTheme(tripId, variantId)
      .then(r => setRevise(r.proposal
        ? { status: "ready", proposal: r.proposal }
        : { status: "idle", note: "Nothing in the feedback calls for a change. The plan can stay as it is." }))
      .catch(() => setRevise({ status: "error" }));
  };

  const decide = (target: { changeId: string } | { all: true }, decision: "accepted" | "rejected" | null) => {
    if (revise.status !== "ready") return;
    const proposal = revise.proposal;
    // Show it straight away; the server's answer replaces it.
    const ids = "all" in target ? proposal.changes.map(c => c.id) : [target.changeId];
    setRevise({ status: "ready", proposal: { ...proposal, changes: proposal.changes.map(c => (ids.includes(c.id) ? { ...c, decision } : c)) } });
    decideChange(tripId, variantId, proposal.id, target, decision)
      .then(r => setRevise({ status: "ready", proposal: r.proposal }))
      .catch(() => setRevise({ status: "ready", proposal }));
  };

  const publish = () => {
    if (revise.status !== "ready") return;
    setPublishing(true);
    setPublishError(null);
    publishRevision(tripId, variantId, revise.proposal.id)
      .then(p => {
        setJustPublished(p);
        setTab("overview");
        quiet.current = true;
        setVersion(undefined);
        setAttempt(a => a + 1);
        onPublished?.(p);
      })
      .catch(() => setPublishError("Couldn't publish. Try again in a moment."))
      .finally(() => setPublishing(false));
  };

  const data = load.status === "ready" ? load.data : null;
  const showTabs = !!data?.hasFeedback && !justPublished;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="shrink-0 border-b border-border px-5 pt-5 sm:px-8 sm:pt-7">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 pr-10 sm:pr-8">
          <div className="min-w-0">
            {themeLabel && (
              <p className="truncate text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">{themeLabel}</p>
            )}
            <DialogTitle className="mt-1 font-display text-3xl font-normal leading-tight sm:text-4xl">The crew's take</DialogTitle>
          </div>
          {data && <VersionSwitch data={data} onPick={pickVersion} />}
        </div>
        <div className={cn("mt-4 flex flex-wrap items-center gap-x-4 gap-y-2", showTabs ? "pb-4" : "pb-5")}>
          {data && <Participation data={data} />}
          <DialogDescription className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Lock aria-hidden className="h-3 w-3" /> Only you can see this page, names included.
          </DialogDescription>
        </div>
        {showTabs && data && (
          <div role="tablist" aria-label="Feedback views" className="-mb-px flex gap-6">
            <TabButton id="overview" active={tab === "overview"} onClick={() => setTab("overview")}>Overview</TabButton>
            <TabButton id="all" active={tab === "all"} onClick={() => setTab("all")}>
              All feedback
              <span className="ml-1.5 rounded-full bg-muted px-1.5 text-xs font-semibold text-foreground">{data.counts.weighedIn}</span>
            </TabButton>
          </div>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {load.status === "loading" && (
          <div className="flex justify-center py-24"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        )}
        {load.status === "error" && (
          <div className="px-6 py-20 text-center">
            <p className="mb-4 text-base text-foreground">Couldn't load the feedback.</p>
            <Button variant="outline" onClick={() => setAttempt(a => a + 1)}>Try again</Button>
          </div>
        )}
        {data && (
          <div
            role={showTabs ? "tabpanel" : undefined}
            id={showTabs ? `crew-panel-${tab}` : undefined}
            className="px-5 py-6 sm:px-8 sm:py-8"
          >
            {justPublished ? (
              <PublishedPanel published={justPublished} linkToken={data.linkToken} onClose={onClose} />
            ) : tab === "all" && data.hasFeedback ? (
              <AllFeedback data={data} />
            ) : (
              <Overview
                data={data}
                picks={(data.picks?.length ?? 0) > 0
                  ? <Picks picks={data.picks!} current={variantId} labels={themeLabels ?? {}} />
                  : undefined}
                summary={summary}
                revise={revise}
                publishing={publishing}
                publishError={publishError}
                onRetrySummary={() => setAttempt(a => a + 1)}
                onPickVersion={pickVersion}
                onSeeAll={() => setTab("all")}
                onStart={startRevision}
                onDecide={decide}
                onPublish={publish}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Header ───────────────────────────────────────────────────────────────────

function TabButton({ id, active, onClick, children }: { id: Tab; active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      id={`crew-tab-${id}`}
      aria-selected={active}
      aria-controls={`crew-panel-${id}`}
      onClick={onClick}
      className={cn(
        "inline-flex min-h-11 items-center border-b-2 text-sm font-semibold transition-colors",
        active ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function VersionSwitch({ data, onPick }: { data: CrewFeedbackData; onPick: (v: number | undefined) => void }) {
  if (data.versions.length < 2) return null;
  const latest = data.versions[data.versions.length - 1].number;
  return (
    <div role="group" aria-label="Version" className="inline-flex rounded-full bg-muted p-1">
      {data.versions.map(v => {
        const active = v.number === data.version.number;
        return (
          <button
            key={v.number}
            type="button"
            aria-pressed={active}
            aria-label={v.number === latest ? `v${v.number} · live` : `v${v.number}`}
            onClick={() => onPick(v.number === latest ? undefined : v.number)}
            className={cn(
              "inline-flex h-8 items-center rounded-full px-3.5 text-sm font-semibold transition-colors",
              active ? "bg-background text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground",
            )}
          >
            v{v.number}
            {v.number === latest && <span className="ml-1 font-medium text-success">· live</span>}
          </button>
        );
      })}
    </div>
  );
}

function statusOf(p: CrewPerson) {
  if (p.overall) return { rank: 0, label: "Weighed in", avatar: "bg-marigold text-foreground" };
  if (p.openedThisTheme) return { rank: 1, label: "Opened, no take yet", avatar: "bg-muted text-foreground" };
  return { rank: 2, label: "Hasn't opened this theme", avatar: "bg-muted text-muted-foreground" };
}

// Who weighed in first, then who opened it, then the rest.
const byStatus = (people: CrewPerson[]) => [...people].sort((a, b) => statusOf(a).rank - statusOf(b).rank);

function Avatar({ person, className }: { person: CrewPerson; className?: string }) {
  return (
    <span aria-hidden className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold", statusOf(person).avatar, className)}>
      {person.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

// One line instead of three tiles: who weighed in out of who joined, then
// how many opened the link.
function Participation({ data }: { data: CrewFeedbackData }) {
  const { counts, people, versions, version } = data;
  const shown = byStatus(people).slice(0, 5);
  const onVersion = versions.length > 1 ? ` on v${version.number}` : "";
  return (
    <div className="flex items-center gap-3">
      {shown.length > 0 && (
        <div className="flex -space-x-2">
          {shown.map((p, i) => <Avatar key={i} person={p} className="h-7 w-7 ring-2 ring-background" />)}
        </div>
      )}
      <p className="text-sm text-muted-foreground" data-testid="participation">
        {counts.joined > 0 ? (
          <>
            <span className="font-semibold text-foreground">{counts.weighedIn} of {counts.joined}</span> weighed in{onVersion}
          </>
        ) : (
          "No one has joined yet"
        )}
        {counts.opened > 0 && <> · {counts.opened} opened the link</>}
      </p>
    </div>
  );
}

// ── Overview: the next step ──────────────────────────────────────────────────

function Overview({
  data, picks, summary, revise, publishing, publishError, onRetrySummary, onPickVersion, onSeeAll, onStart, onDecide, onPublish,
}: {
  data: CrewFeedbackData;
  /** The crew's pick across a whole-trip link's options, when there is one. */
  picks?: ReactNode;
  summary: SummaryState;
  revise: ReviseState;
  publishing: boolean;
  publishError: string | null;
  onRetrySummary: () => void;
  onPickVersion: (v: number | undefined) => void;
  onSeeAll: () => void;
  onStart: () => void;
  onDecide: (target: { changeId: string } | { all: true }, decision: "accepted" | "rejected" | null) => void;
  onPublish: () => void;
}) {
  const { version, versions } = data;
  const latest = versions[versions.length - 1]?.number ?? version.number;
  const changelog = version.changelog ?? [];
  const inReview = version.isCurrent && revise.status === "ready";

  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_17rem] lg:gap-12">
      <div className="min-w-0 space-y-6">
        {!version.isCurrent && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-muted/60 px-4 py-3 text-sm text-foreground">
            <p>This is version {version.number}. Version {latest} is live, so this one is history.</p>
            <button type="button" onClick={() => onPickVersion(undefined)} className="inline-flex min-h-9 items-center gap-1 font-semibold text-primary">
              Go to v{latest} <ArrowRight aria-hidden className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {!data.hasFeedback ? (
          <Waiting data={data} />
        ) : (
          <>
            {inReview
              ? <GistLine state={summary} weighedIn={data.counts.weighedIn} />
              : <SummaryCard state={summary} onRetry={onRetrySummary} weighedIn={data.counts.weighedIn} />}
            {version.isCurrent && (revise.status === "ready" ? (
              <Review
                proposal={revise.proposal}
                nextVersion={version.number + 1}
                publishing={publishing}
                publishError={publishError}
                onDecide={onDecide}
                onPublish={onPublish}
                onStartOver={onStart}
              />
            ) : (
              <ReviseCta state={revise} nextVersion={version.number + 1} onStart={onStart} />
            ))}
          </>
        )}
      </div>

      <aside className="min-w-0 space-y-8">
        {picks}
        <CrewList people={data.people} linkToken={data.linkToken} onSeeAll={data.hasFeedback ? onSeeAll : undefined} />
        {data.hasFeedback && changelog.length > 0 && <WhatChanged number={version.number} changelog={changelog} compact />}
      </aside>
    </div>
  );
}

function Waiting({ data }: { data: CrewFeedbackData }) {
  const { number, isCurrent } = data.version;
  const changelog = data.version.changelog ?? [];
  if (!isCurrent) {
    return (
      <div className="space-y-6">
        {changelog.length > 0 && <WhatChanged number={number} changelog={changelog} />}
        <p className="rounded-2xl bg-muted/50 px-5 py-4 text-base text-foreground">No one weighed in on version {number}.</p>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {changelog.length > 0 && <WhatChanged number={number} changelog={changelog} />}
      <div className="rounded-3xl border border-dashed border-border px-6 py-10 text-center">
        <span aria-hidden className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Users className="h-5 w-5" />
        </span>
        <p className="mt-4 font-display text-2xl text-foreground">Waiting on the crew</p>
        <p className="mx-auto mt-2 max-w-md text-sm text-foreground/80">
          {number > 1
            ? `Feedback on version ${number} starts fresh. It shows up here as friends weigh in.`
            : "No one has weighed in yet. Once friends open your link and add their take, it shows up here."}
        </p>
        {data.linkToken && (
          <div className="mt-5 flex justify-center"><CopyLinkButton token={data.linkToken} label="Copy link to nudge them" /></div>
        )}
      </div>
    </div>
  );
}

// Whole-trip links: which option each friend would pick, across every option,
// most picked first, with the one this page is about marked. In the crew
// list's style, with a thin bar to compare them at a glance.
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
      <ul className="space-y-3">
        {sorted.map(p => (
          <li key={p.variantId} className="text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate font-semibold text-foreground">{labels[p.variantId] ?? "An option no longer in this trip"}</span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{p.names.length} of {total}</span>
            </div>
            <div aria-hidden className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
              <div
                className={cn("h-full rounded-full", p.variantId === current ? "bg-foreground" : "bg-foreground/30")}
                style={{ width: `${total ? (p.names.length / total) * 100 : 0}%` }}
              />
            </div>
            <p className="mt-1 truncate text-xs text-muted-foreground">
              {p.variantId === current && <span className="font-medium text-foreground">This option · </span>}
              {p.names.join(", ")}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">{children}</h3>;
}

// "2 of 5 · Sam, Priya": weight and who at a glance. With one person it's
// always them, so it says nothing.
const Who = ({ names, of }: { names: string[]; of: number }) => (of > 1 ? (
  <span className="mt-1 block text-xs text-muted-foreground">
    <span className="font-semibold text-foreground/80">{names.length} of {of}</span> · {names.join(", ")}
  </span>
) : null);

function SummaryCard({ state, onRetry, weighedIn }: { state: SummaryState; onRetry: () => void; weighedIn: number }) {
  if (state.status === "idle") return null;
  return (
    <section aria-label="AI summary" className="rounded-3xl border border-border bg-card p-6 shadow-medium sm:p-7">
      <p className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.14em] text-primary">
        <Sparkles aria-hidden className="h-3.5 w-3.5" /> The gist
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

// While the organizer reviews changes, the gist shrinks to its verdict.
function GistLine({ state, weighedIn }: { state: SummaryState; weighedIn: number }) {
  if (state.status !== "ready") return null;
  return (
    <details className="group rounded-2xl border border-border bg-card px-5 py-3.5 text-sm">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-foreground [&::-webkit-details-marker]:hidden">
        <span><span className="font-semibold">The gist:</span> {state.summary.verdict}</span>
        <ChevronDown aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="pt-4"><SummaryContent summary={state.summary} weighedIn={weighedIn} hideVerdict /></div>
    </details>
  );
}

function Group({ title, dot, children }: { title: string; dot: string; children: ReactNode }) {
  return (
    <div>
      <h4 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <span aria-hidden className={`h-2 w-2 rounded-full ${dot}`} />{title}
      </h4>
      <ul className="mt-1 divide-y divide-border/60">{children}</ul>
    </div>
  );
}

function SummaryContent({ summary, weighedIn, hideVerdict }: { summary: CrewSummary; weighedIn: number; hideVerdict?: boolean }) {
  const of = Math.max(weighedIn, 1);
  return (
    <div className="space-y-6">
      {!hideVerdict && <p className="font-display text-2xl leading-snug text-foreground sm:text-3xl">{summary.verdict}</p>}
      {summary.change.length > 0 && (
        <Group title="Change" dot="bg-marigold">
          {summary.change.map((c, i) => (
            <li key={i} className="py-3 text-sm">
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
            <li key={i} className="py-3 text-sm">
              <p className="font-semibold text-foreground">{d.what}</p>
              <ul className="mt-1 space-y-1.5">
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
            <li key={i} className="py-3 text-sm">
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

function CrewList({ people, linkToken, onSeeAll }: { people: CrewPerson[]; linkToken: string | null; onSeeAll?: () => void }) {
  return (
    <section aria-label="The crew">
      <SectionTitle>The crew</SectionTitle>
      {people.length === 0 ? (
        <div className="space-y-3 text-sm text-muted-foreground">
          <p>Friends show up here once they open your link and add their name.</p>
          {linkToken && <CopyLinkButton token={linkToken} size="sm" />}
        </div>
      ) : (
        <ul className="space-y-1">
          {byStatus(people).map((p, i) => {
            const take = SENTIMENT_OPTIONS.find(o => o.value === p.overall?.sentiment);
            return (
              <li key={i} className="flex items-center gap-2.5 py-1">
                <Avatar person={p} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-foreground">{p.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {take ? take.label : p.openedThisTheme ? "Opened, no take yet" : "Hasn't opened it"}
                  </span>
                </span>
                {take && <span aria-hidden className="text-base">{take.emoji}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {onSeeAll && (
        <button type="button" onClick={onSeeAll} className="mt-3 inline-flex min-h-9 items-center gap-1 text-sm font-semibold text-primary">
          See everyone's feedback <ArrowRight aria-hidden className="h-3.5 w-3.5" />
        </button>
      )}
    </section>
  );
}

function CopyLinkButton({ token, label = "Copy link", size = "default", variant = "outline" }: {
  token: string;
  label?: string;
  size?: "sm" | "default" | "lg";
  variant?: "outline" | "default";
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(feedbackUrlFor(token));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: nothing to show.
    }
  };
  return (
    <Button type="button" variant={variant} size={size} onClick={copy} className="gap-1.5">
      {copied ? <Check aria-hidden className="h-4 w-4" /> : <Copy aria-hidden className="h-4 w-4" />}
      {copied ? "Copied" : label}
    </Button>
  );
}

// ── Revising ─────────────────────────────────────────────────────────────────

const CHANGE_META: Record<ChangeType | "edit", { label: string; icon: typeof Plus }> = {
  swap: { label: "Swap", icon: ArrowRightLeft },
  reorder: { label: "Move", icon: MoveRight },
  cut: { label: "Cut", icon: Scissors },
  add: { label: "Add", icon: Plus },
  edit: { label: "Edit", icon: Pencil },
};
const metaFor = (type: string | null) => CHANGE_META[(type ?? "edit") as ChangeType] ?? CHANGE_META.edit;

// A change's kind as a round neutral marker, the way a person has an avatar:
// the same in the review, the success screen and "what changed". It turns
// into a green check once a change is accepted.
function ChangeMarker({ type, accepted, size = "md" }: { type: string | null; accepted?: boolean; size?: "sm" | "md" }) {
  const meta = metaFor(type);
  const Icon = accepted ? Check : meta.icon;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full transition-colors",
        size === "sm" ? "h-7 w-7" : "h-8 w-8",
        accepted ? "bg-success text-white" : "bg-muted text-foreground",
      )}
    >
      <Icon aria-hidden className={size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4"} />
      <span className="sr-only">{accepted ? "Accepted" : meta.label}</span>
    </span>
  );
}

// The next step, kept in view at the foot of the gist however long it runs.
function ReviseCta({ state, nextVersion, onStart }: { state: ReviseState; nextVersion: number; onStart: () => void }) {
  return (
    <section
      aria-label="Revise with feedback"
      className="sticky bottom-3 z-10 rounded-2xl border border-primary/25 bg-card/95 p-4 shadow-medium backdrop-blur sm:p-5"
    >
      {state.status === "working" ? (
        <div role="status" className="space-y-3">
          <p className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-primary" /> Working through everyone's feedback…
          </p>
          <div className="h-1 overflow-hidden rounded-full bg-primary/10">
            <div className="h-full w-1/3 animate-pulse rounded-full bg-primary/60" />
          </div>
          <p className="text-sm text-muted-foreground">This takes about a minute. It also checks opening hours and travel time for anything new.</p>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
            <div className="min-w-0">
              <p className="font-display text-xl leading-snug text-foreground">Ready for version {nextVersion}?</p>
              <p className="mt-0.5 text-sm text-foreground/80">
                Get suggested changes from what everyone said. You pick which to keep, and nothing reaches friends until you publish.
              </p>
            </div>
            <Button size="lg" className="shrink-0 gap-2" onClick={onStart}>
              <Sparkles aria-hidden className="h-4 w-4" />Revise with feedback
            </Button>
          </div>
          {state.status === "idle" && state.note && <p className="rounded-xl bg-muted/60 px-3 py-2 text-sm text-foreground">{state.note}</p>}
          {state.status === "error" && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground"><AlertCircle className="h-4 w-4" /> That didn't come through. Try again.</p>
          )}
        </div>
      )}
    </section>
  );
}

function Review({ proposal, nextVersion, publishing, publishError, onDecide, onPublish, onStartOver }: {
  proposal: Proposal;
  nextVersion: number;
  publishing: boolean;
  publishError: string | null;
  onDecide: (target: { changeId: string } | { all: true }, decision: "accepted" | "rejected" | null) => void;
  onPublish: () => void;
  onStartOver: () => void;
}) {
  const { changes } = proposal;
  const accepted = changes.filter(c => c.decision === "accepted").length;
  const undecided = changes.filter(c => !c.decision).length;
  return (
    <section aria-label="Suggested changes" className="space-y-5">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.14em] text-primary">Draft of version {nextVersion}</p>
        <h3 className="mt-1 font-display text-3xl leading-tight text-foreground">
          {changes.length} suggested {changes.length === 1 ? "change" : "changes"}
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          Accept the ones you want. Nothing reaches your friends until you publish, and they see what changed, never names.
        </p>
      </div>

      <div className="overflow-hidden rounded-2xl border border-border bg-card">
        <div className="flex min-h-11 items-center justify-between gap-3 border-b border-border/70 px-5 py-2 text-xs text-muted-foreground">
          <span>{undecided > 0 ? `${undecided} of ${changes.length} to decide` : "All decided"}</span>
          {undecided > 0 && (
            <button type="button" onClick={() => onDecide({ all: true }, "accepted")} className="min-h-9 text-sm font-semibold text-primary hover:underline underline-offset-4">
              Accept all
            </button>
          )}
        </div>
        <ul className="divide-y divide-border/70">
          {changes.map(c => (
            <ChangeRow key={c.id} change={c} onDecide={d => onDecide({ changeId: c.id }, d)} />
          ))}
        </ul>
      </div>

      <div className="sticky bottom-3 z-10 flex flex-col gap-3 rounded-2xl border border-border bg-card/95 p-3 shadow-medium backdrop-blur sm:flex-row sm:items-center sm:justify-between sm:pl-5">
        <p className="text-sm font-semibold text-foreground">{accepted} of {changes.length} accepted</p>
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={onStartOver} className="text-muted-foreground">Start over</Button>
          <Button disabled={!accepted || publishing} onClick={onPublish} className="flex-1 gap-2 sm:flex-none">
            {publishing ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {accepted ? `Publish version ${nextVersion} with ${accepted} ${accepted === 1 ? "change" : "changes"}` : "Accept a change to publish"}
          </Button>
        </div>
      </div>
      {publishError && <p className="text-sm text-destructive">{publishError}</p>}
    </section>
  );
}

// One change, laid out like a person in Everyone: a round marker on the left
// (what kind of change, or a check once accepted), the change and why in the
// middle, and the call on the right.
function ChangeRow({ change: c, onDecide }: { change: ProposedChange; onDecide: (d: "accepted" | "rejected" | null) => void }) {
  const names = [...new Set(c.refs.flatMap(r => r.names))];
  const notes = [
    ...c.flags.map(f => ({ icon: f.kind === "travel" ? MapPin : Clock, text: f.text })),
    ...(c.bookAhead.add.length > 0 || c.bookAhead.remove.length > 0
      ? [{
        icon: Bookmark,
        text: `Book-ahead: ${[...c.bookAhead.add.map(b => `adds ${b.item}`), ...c.bookAhead.remove.map(b => `drops ${b}`)].join("; ")}`,
      }]
      : []),
  ];
  const rejected = c.decision === "rejected";
  return (
    <li className="flex flex-col gap-3 px-5 py-4 text-sm sm:flex-row sm:items-start sm:gap-4">
      <div className={cn("flex min-w-0 flex-1 items-start gap-3", rejected && "opacity-50")}>
        <ChangeMarker type={c.type} accepted={c.decision === "accepted"} />
        <div className="min-w-0 flex-1 pt-1">
          <p className={cn("font-semibold text-foreground", rejected && "line-through decoration-muted-foreground/60")}>{c.summary}</p>
          <p className="mt-0.5 text-muted-foreground">{c.reason}</p>
          {c.newStop && <p className="mt-0.5 text-muted-foreground">{c.newStop.name}: {c.newStop.description}</p>}
          {(notes.length > 0 || names.length > 0) && (
            <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
              {notes.map((n, i) => {
                const NoteIcon = n.icon;
                return (
                  <li key={i} className="flex items-start gap-1.5">
                    <NoteIcon aria-hidden className="mt-0.5 h-3 w-3 shrink-0" />
                    {n.text}
                  </li>
                );
              })}
              {names.length > 0 && (
                <li className="flex items-start gap-1.5">
                  <Users aria-hidden className="mt-0.5 h-3 w-3 shrink-0" />
                  From {names.join(", ")}
                </li>
              )}
            </ul>
          )}
        </div>
      </div>
      <div role="group" aria-label={`Decide: ${c.summary}`} className="flex shrink-0 gap-1.5 pl-11 sm:pl-0">
        <button
          type="button"
          aria-pressed={rejected}
          onClick={() => onDecide(rejected ? null : "rejected")}
          className={cn(
            "inline-flex h-9 items-center rounded-full px-3.5 text-sm font-semibold transition-colors",
            rejected ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          Skip
        </button>
        <button
          type="button"
          aria-pressed={c.decision === "accepted"}
          onClick={() => onDecide(c.decision === "accepted" ? null : "accepted")}
          className={cn(
            "inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-sm font-semibold transition-colors",
            c.decision === "accepted"
              ? "border-foreground bg-foreground text-background"
              : "border-border bg-background text-foreground hover:border-foreground/40",
          )}
        >
          <Check aria-hidden className="h-3.5 w-3.5" /> Accept
        </button>
      </div>
    </li>
  );
}

// ── Versions ─────────────────────────────────────────────────────────────────

type ChangeLine = { type: string | null; summary: string; reason: string };

// What a version changed, as rows in one card, like the review's: marker,
// the change, and why. Book-ahead updates, when there are any, are the last row.
function ChangeList({ changes, bookAhead }: { changes: ChangeLine[]; bookAhead?: { added: string[]; removed: string[] } }) {
  const booked = bookAhead && (bookAhead.added.length > 0 || bookAhead.removed.length > 0);
  return (
    <ul className="divide-y divide-border/70 overflow-hidden rounded-2xl border border-border bg-card text-left">
      {changes.map((c, i) => (
        <li key={i} className="flex items-start gap-3 px-5 py-4 text-sm">
          <ChangeMarker type={c.type} />
          <div className="min-w-0 flex-1 pt-1">
            <p className="font-semibold text-foreground">{c.summary}</p>
            {c.reason && <p className="mt-0.5 text-muted-foreground">{c.reason}</p>}
          </div>
        </li>
      ))}
      {booked && (
        <li className="flex items-start gap-3 px-5 py-4 text-sm">
          <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-foreground">
            <Bookmark className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1 pt-1">
            <p className="font-semibold text-foreground">Book-ahead list updated</p>
            {bookAhead.added.map(b => <p key={b} className="mt-0.5 text-muted-foreground">Added {b}</p>)}
            {bookAhead.removed.map(b => <p key={b} className="mt-0.5 text-muted-foreground">{b}, no longer needed</p>)}
          </div>
        </li>
      )}
    </ul>
  );
}

const LiveLabel = () => (
  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
    <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-success" /> Live
  </span>
);

function WhatChanged({ number, changelog, compact }: { number: number; changelog: ChangelogEntry[]; compact?: boolean }) {
  const changes = changelog.map(c => ({ type: c.changeType, summary: c.summary, reason: c.reason }));
  if (compact) {
    // Beside the crew list, in its style: marker and one line each.
    return (
      <section aria-label={`What changed in version ${number}`}>
        <SectionTitle>What changed in v{number}</SectionTitle>
        <ul className="space-y-2.5">
          {changes.map((c, i) => (
            <li key={i} className="flex items-start gap-2.5 text-sm text-foreground">
              <ChangeMarker type={c.type} size="sm" />
              <span className="min-w-0 pt-1">{c.summary}</span>
            </li>
          ))}
        </ul>
      </section>
    );
  }
  return (
    <section aria-label={`What changed in version ${number}`}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">What changed in version {number}</h3>
        <LiveLabel />
      </div>
      <ChangeList changes={changes} />
    </section>
  );
}

// Right after publishing: say plainly that it worked, what went out, and
// what happens next.
function PublishedPanel({ published, linkToken, onClose }: { published: Published; linkToken: string | null; onClose?: () => void }) {
  const n = published.changelog.filter(c => c.change_type !== "edit").length;
  return (
    <div role="status" className="mx-auto max-w-xl py-2 sm:py-6">
      <div className="text-center">
        <span aria-hidden className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-success text-white duration-500 animate-in fade-in zoom-in-50">
          <Check className="h-7 w-7" strokeWidth={2.5} />
        </span>
        <h3 className="mt-5 font-display text-4xl leading-tight text-foreground">Version {published.versionNumber} is live</h3>
        <p className="mx-auto mt-2 max-w-md text-base text-muted-foreground">
          {n} {n === 1 ? "change" : "changes"} went out. Everyone with your link now sees the new plan and what changed, and their feedback starts fresh.
        </p>
      </div>

      {(published.changelog.length > 0 || published.bookAhead.added.length > 0 || published.bookAhead.removed.length > 0) && (
        <section aria-label="What went out" className="mt-8">
          <SectionTitle>What went out</SectionTitle>
          <ChangeList
            changes={published.changelog.map(c => ({ type: c.change_type, summary: c.summary, reason: c.reason }))}
            bookAhead={published.bookAhead}
          />
        </section>
      )}

      <div className="mt-8 flex flex-col gap-2 sm:flex-row sm:justify-center">
        {onClose && <Button size="lg" onClick={onClose}>See the new plan</Button>}
        {linkToken && <CopyLinkButton token={linkToken} size="lg" label="Copy link for the crew" />}
      </div>
    </div>
  );
}

// ── All feedback: everything people said ─────────────────────────────────────
//
// One pattern throughout: a label, a card, and rows with the thing on the
// left and what people said on the right. A marigold dot marks a row that
// asks for a change; everything else stays quiet.

function AllFeedback({ data }: { data: CrewFeedbackData }) {
  const ideas = data.ideas ?? [];
  return (
    <div className="mx-auto max-w-3xl space-y-10">
      <HowItLanded data={data} />
      {data.tallies.stops.length > 0 && <Stops stops={data.tallies.stops} />}
      {ideas.length > 0 && <Ideas ideas={ideas} />}
      <People people={data.people} />
    </div>
  );
}

const Card = ({ children }: { children: ReactNode }) => (
  <ul className="divide-y divide-border/70 overflow-hidden rounded-2xl border border-border bg-card">{children}</ul>
);

const AttentionDot = ({ on }: { on: boolean }) => (
  <span aria-hidden className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", on ? "bg-marigold" : "bg-transparent")} />
);

/** "Just right" when one person answered; "2 more · 1 just right" when people split. */
function tally(entries: { label: string; count: number }[]): string {
  const given = entries.filter(e => e.count > 0).sort((a, b) => b.count - a.count);
  const total = given.reduce((n, e) => n + e.count, 0);
  if (total === 1) return given[0].label;
  return given.map(e => `${e.count} ${e.label.toLowerCase()}`).join(" · ");
}

const directionLabel = (key: VibeKey, d: VibeDirection) =>
  VIBE_LABELS[key].scale[d === "less" ? 0 : d === "just_right" ? 1 : 2];

function HowItLanded({ data }: { data: CrewFeedbackData }) {
  const { sentiments, vibes } = data.tallies;
  const answeredVibes = vibes.filter(v => v.more + v.just_right + v.less > 0);
  const rows = [
    {
      key: "overall",
      label: "Overall",
      value: tally(SENTIMENT_OPTIONS.map(o => ({ label: `${o.emoji} ${o.label}`, count: sentiments[o.value] }))),
      attention: sentiments.needs_changes > 0,
    },
    ...answeredVibes.map(v => {
      const top = Math.max(v.less, v.just_right, v.more);
      return {
        key: v.key,
        label: `${VIBE_LABELS[v.key].emoji} ${VIBE_LABELS[v.key].label}`,
        value: tally((["less", "just_right", "more"] as const).map(d => ({ label: directionLabel(v.key, d), count: v[d] }))),
        attention: v.just_right < top,
      };
    }),
  ];
  return (
    <section>
      <SectionTitle>How it landed</SectionTitle>
      <Card>
        {rows.map(r => (
          <li key={r.key} className="flex items-start gap-3 px-5 py-3.5 text-sm">
            <AttentionDot on={r.attention} />
            <span className="min-w-0 flex-1 font-medium text-foreground">{r.label}</span>
            <span className={cn("text-right", r.attention ? "font-semibold text-foreground" : "text-muted-foreground")}>{r.value}</span>
          </li>
        ))}
      </Card>
    </section>
  );
}

function Stops({ stops }: { stops: CrewFeedbackData["tallies"]["stops"] }) {
  // The ones someone didn't want come first.
  const sorted = [...stops].sort((a, b) => b.notForMe.length - a.notForMe.length || a.dayNumber - b.dayNumber);
  return (
    <section>
      <SectionTitle>Stops people reacted to</SectionTitle>
      <Card>
        {sorted.map(s => {
          const reasons = REASON_OPTIONS.filter(r => s.reasons[r.value]).map(r => r.label.toLowerCase());
          return (
            <li key={s.stopId} className="flex items-start gap-3 px-5 py-3.5 text-sm">
              <AttentionDot on={s.notForMe.length > 0} />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-foreground">{s.name}</p>
                <div className="mt-0.5 space-y-0.5 text-muted-foreground">
                  {s.notForMe.length > 0 && (
                    <p className="text-foreground">🙅 {s.notForMe.join(", ")}{reasons.length > 0 && <span className="text-muted-foreground"> · {reasons.join(", ")}</span>}</p>
                  )}
                  {s.love.length > 0 && <p>😍 {s.love.join(", ")}</p>}
                  {s.fine.length > 0 && <p>👌 {s.fine.join(", ")}</p>}
                </div>
              </div>
              <span className="shrink-0 text-muted-foreground">Day {s.dayNumber}</span>
            </li>
          );
        })}
      </Card>
    </section>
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
      <ul className="divide-y divide-border/70 overflow-hidden rounded-2xl border border-border bg-card">
        {[...groups.values()].map(group => {
          const first = group[0];
          const thumb = group.find(i => i.thumbnailUrl)?.thumbnailUrl ?? null;
          const where = first.stop
            ? `Instead of ${first.stop.name ?? "a stop"}${first.stop.dayNumber ? ` · Day ${first.stop.dayNumber}` : ""}`
            : "For the trip";
          return (
            <li key={first.id} className="flex items-start gap-3 px-5 py-3.5 text-sm">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-base" aria-hidden>
                {thumb ? <img src={thumb} alt="" className="h-full w-full object-cover" /> : IDEA_SOURCES[first.source].emoji}
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-medium text-foreground">
                  {first.status === "pending" && first.source !== "place" ? IDEA_SOURCES[first.source].reading : first.place?.name ?? first.label}
                </p>
                <p className="text-muted-foreground">{where}{first.summary ? ` · ${first.summary}` : ""}</p>
                <ul className="mt-1.5 space-y-1">
                  {group.map(i => (
                    <li key={i.id} className="text-muted-foreground">
                      <span className="font-medium text-foreground">{i.by}</span>
                      <span> · </span>
                      {i.url && /^https?:\/\//.test(i.url)
                        ? <a href={i.url} target="_blank" rel="noopener noreferrer nofollow" className="underline underline-offset-2 hover:text-foreground">{IDEA_SOURCES[i.source].name}</a>
                        : <span>typed it in</span>}
                      {i.status === "error" && <span> (couldn't read it)</span>}
                      {i.note && <span className="block italic">"{i.note}"</span>}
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

const STATUS_DOT = ["bg-success", "bg-marigold", "bg-border"];

function People({ people }: { people: CrewPerson[] }) {
  return (
    <section>
      <SectionTitle>Everyone</SectionTitle>
      <ul className="divide-y divide-border/70 overflow-hidden rounded-2xl border border-border bg-card">
        {byStatus(people).map((p, i) => {
          const status = statusOf(p);
          const take = SENTIMENT_OPTIONS.find(o => o.value === p.overall?.sentiment);
          const vibes = (Object.entries(p.vibes) as [VibeKey, VibeDirection][]);
          // Only what they'd change; "just right" goes without saying.
          const asks = vibes.filter(([, d]) => d !== "just_right")
            .map(([k, d]) => `${VIBE_LABELS[k].label}: ${directionLabel(k, d)}`);
          const hasDetail = !!take || vibes.length > 0 || p.stops.length > 0;
          return (
            <li key={i} className="px-5 py-4 text-sm">
              <div className="flex items-center gap-3">
                <Avatar person={p} />
                <p className="min-w-0 flex-1 truncate font-semibold text-foreground">{p.name}</p>
                <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <span aria-hidden className={cn("h-1.5 w-1.5 rounded-full", STATUS_DOT[status.rank])} />
                  {status.label}
                </span>
              </div>
              {hasDetail && (
                <div className="mt-3 space-y-2 pl-11">
                  {take && (
                    <div>
                      <p className="text-foreground"><span aria-hidden className="mr-1">{take.emoji}</span><span className="font-medium">{take.label}</span></p>
                      {p.overall?.note && <p className="mt-0.5 italic text-muted-foreground">"{p.overall.note}"</p>}
                    </div>
                  )}
                  {vibes.length > 0 && (
                    <p className="text-muted-foreground">
                      {asks.length > 0 ? `${asks.join(" · ")}${asks.length < vibes.length ? " · the rest just right" : ""}` : "Vibes: all just right"}
                    </p>
                  )}
                  {p.stops.length > 0 && (
                    <ul className="space-y-1">
                      {p.stops.map(r => {
                        const reaction = REACTION_OPTIONS.find(o => o.value === r.reaction);
                        const reasons = REASON_OPTIONS.filter(o => r.reasons.includes(o.value)).map(o => o.label.toLowerCase());
                        return (
                          <li key={r.stopId} className="text-muted-foreground">
                            <span aria-hidden className="mr-1.5">{reaction?.emoji}</span>
                            <span className="text-foreground">{r.name}</span>
                            <span> · {reaction?.label}{reasons.length ? `, ${reasons.join(", ")}` : ""}</span>
                            {r.note && <span className="block pl-6 italic">"{r.note}"</span>}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
