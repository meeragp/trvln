import { useState, type FormEvent, type ReactNode } from "react";
import { Check, Loader2, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  sendOverall, sendReaction, sendVibes,
  type FeedbackState, type MyFeedback, type Participation, type Reaction, type ReactionReason,
  type Sentiment, type StopReaction, type VibeDirection, type VibeKey,
} from "@/lib/groupFeedback";

// What a friend says about a shared plan: an overall take (the one thing that
// counts as weighing in), an optional vibe check, and optional reactions on
// single stops. Built for a phone and for under 30 seconds: two taps for the
// take, one per vibe.

const SENTIMENT_OPTIONS: { value: Sentiment; emoji: string; label: string; prompt: string }[] = [
  { value: "love", emoji: "😍", label: "Love it", prompt: "What are you most excited about?" },
  { value: "mostly_good", emoji: "👍", label: "Mostly good", prompt: "What would you tweak?" },
  { value: "needs_changes", emoji: "🛠️", label: "Needs changes", prompt: "What should change?" },
];

type VibeCopy = {
  emoji: string;
  label: string;
  /** Shown under the label instead of the examples when the scale needs explaining. */
  question?: string;
  /** Segment labels for less / just right / more. */
  scale: [string, string, string];
  /** How a "less" / "more" answer reads back in the summary. */
  summary: [string, string];
};

// Food isn't a quantity: everyone eats the same number of meals. Its scale is
// casual to special; stored as less = more casual, more = more special (the
// revision step reads it that way too).
const VIBE_LABELS: Record<VibeKey, VibeCopy> = {
  food: {
    emoji: "🍽️", label: "Food & drink", question: "Casual spots or special meals?",
    scale: ["More casual", "Just right", "More special"], summary: ["More casual meals", "More special meals"],
  },
  culture: { emoji: "🏛️", label: "Culture & sights", scale: ["Less", "Just right", "More"], summary: ["Less culture", "More culture"] },
  outdoors: { emoji: "🌿", label: "Outdoors", scale: ["Less", "Just right", "More"], summary: ["Less outdoors", "More outdoors"] },
  nightlife: { emoji: "🌙", label: "Nightlife", scale: ["Less", "Just right", "More"], summary: ["Less nightlife", "More nightlife"] },
  downtime: { emoji: "☕", label: "Downtime", scale: ["Less", "Just right", "More"], summary: ["Less downtime", "More downtime"] },
};

const DIRECTIONS: VibeDirection[] = ["less", "just_right", "more"];

const REACTION_OPTIONS: { value: Reaction; emoji: string; label: string }[] = [
  { value: "love", emoji: "😍", label: "Love" },
  { value: "fine", emoji: "👌", label: "Fine" },
  { value: "not_for_me", emoji: "🙅", label: "Not for me" },
];

const REASON_OPTIONS: { value: ReactionReason; label: string }[] = [
  { value: "too_pricey", label: "Too pricey" },
  { value: "not_my_vibe", label: "Not my vibe" },
  { value: "timing", label: "Timing" },
  { value: "been_there", label: "Been there" },
];

const ERROR = "That didn't save. Try again?";

type Step = "overall" | "vibes" | "done";

/** The take card: step 1 overall, step 2 vibe check, then a summary to edit from. */
export function TakeCard({ token, organizer, name, feedback, vibeSections, onChange }: {
  token: string;
  organizer: string | null;
  name: string;
  feedback: FeedbackState;
  vibeSections: { key: VibeKey; examples: string[] }[];
  onChange: (next: FeedbackState) => void;
}) {
  const { mine, status } = feedback;
  const [step, setStep] = useState<Step>(mine.overall ? "done" : "overall");
  const who = organizer ?? "The organizer";

  return (
    <section aria-label="Your take" className="relative z-10 mx-3 -mt-5 rounded-3xl bg-card px-5 pt-5 pb-5 shadow-medium">
      {step === "overall" && (
        <OverallStep
          name={name}
          token={token}
          organizer={organizer}
          initial={mine.overall}
          editing={!!mine.overall}
          onSaved={next => {
            onChange(next);
            setStep(vibeSections.length && !Object.keys(next.mine.vibes).length ? "vibes" : "done");
          }}
          onCancel={mine.overall ? () => setStep("done") : undefined}
        />
      )}
      {step === "vibes" && (
        <VibeStep
          token={token}
          sections={vibeSections}
          initial={mine.vibes}
          onSaved={next => { onChange(next); setStep("done"); }}
          onSkip={() => setStep("done")}
        />
      )}
      {step === "done" && mine.overall && (
        <Summary
          who={who}
          name={name}
          mine={mine}
          hasVibes={vibeSections.length > 0}
          onEditOverall={() => setStep("overall")}
          onEditVibes={() => setStep("vibes")}
        />
      )}
      <ParticipationLine status={status} you={mine.overall ? name : null} />
    </section>
  );
}

function StepLabel({ children }: { children: ReactNode }) {
  return <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">{children}</p>;
}

function OverallStep({ name, token, organizer, initial, editing, onSaved, onCancel }: {
  name: string;
  token: string;
  organizer: string | null;
  initial: MyFeedback["overall"];
  editing: boolean;
  onSaved: (next: FeedbackState) => void;
  onCancel?: () => void;
}) {
  const [sentiment, setSentiment] = useState<Sentiment | null>(initial?.sentiment ?? null);
  const [note, setNote] = useState(initial?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picked = SENTIMENT_OPTIONS.find(o => o.value === sentiment);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!sentiment || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await sendOverall(token, sentiment, note.trim() || null));
    } catch {
      setError(ERROR);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <StepLabel>{editing ? "Your take" : `Hi ${name} · Step 1 of 2`}</StepLabel>
      <h2 className="mt-1 font-display text-[28px] leading-tight text-foreground">How's the plan looking?</h2>
      <div role="radiogroup" aria-label="Your overall take" className="mt-4 grid grid-cols-3 gap-2">
        {SENTIMENT_OPTIONS.map(o => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={sentiment === o.value}
            onClick={() => setSentiment(o.value)}
            className={cn(
              "flex min-h-[92px] flex-col items-center justify-center gap-1.5 rounded-2xl border-2 px-1 py-3 text-sm font-semibold transition-all",
              sentiment === o.value
                ? "border-primary bg-primary/10 text-foreground scale-[1.02]"
                : "border-border bg-background text-foreground hover:border-foreground/30",
            )}
          >
            <span aria-hidden className="text-[28px] leading-none">{o.emoji}</span>
            {o.label}
          </button>
        ))}
      </div>
      {picked && (
        <div className="mt-4">
          <label htmlFor="overall-note" className="text-sm font-medium text-foreground">
            {picked.prompt} <span className="font-normal text-muted-foreground">Optional</span>
          </label>
          <Textarea
            id="overall-note"
            value={note}
            onChange={e => setNote(e.target.value)}
            maxLength={500}
            rows={2}
            placeholder={organizer ? `Only ${organizer} sees this` : "Only the organizer sees this"}
            className="mt-1.5 min-h-[64px] resize-none rounded-xl text-base"
          />
        </div>
      )}
      <div className="mt-4 flex gap-2">
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel} className="h-14 rounded-2xl px-5 text-base">Cancel</Button>
        )}
        <Button type="submit" disabled={!sentiment || busy} className="h-14 flex-1 rounded-2xl text-base font-semibold">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : editing ? "Save" : "Send my take"}
        </Button>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
    </form>
  );
}

function VibeStep({ token, sections, initial, onSaved, onSkip }: {
  token: string;
  sections: { key: VibeKey; examples: string[] }[];
  initial: MyFeedback["vibes"];
  onSaved: (next: FeedbackState) => void;
  onSkip: () => void;
}) {
  const [vibes, setVibes] = useState<Partial<Record<VibeKey, VibeDirection>>>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answered = Object.keys(vibes).length;

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await sendVibes(token, vibes));
    } catch {
      setError(ERROR);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <StepLabel>Step 2 of 2 · Optional</StepLabel>
      <h2 className="mt-1 font-display text-[28px] leading-tight text-foreground">Dial the vibe</h2>
      <p className="mt-1 text-sm text-muted-foreground">Tune what the trip has. Skip any you don't mind.</p>
      <ul className="mt-4 space-y-4">
        {sections.map(({ key, examples }) => {
          const { emoji, label, question, scale } = VIBE_LABELS[key];
          return (
            <li key={key}>
              <p id={`vibe-${key}`} className="flex items-center gap-2 text-base font-semibold text-foreground">
                <span aria-hidden>{emoji}</span>{label}
              </p>
              {question ? (
                <p className="text-xs text-muted-foreground">{question}</p>
              ) : examples.length > 0 && (
                <p className="truncate text-xs text-muted-foreground">Like {examples.join(", ")}</p>
              )}
              <div role="radiogroup" aria-labelledby={`vibe-${key}`} className="mt-2 grid grid-cols-3 gap-1 rounded-2xl bg-muted/60 p-1">
                {DIRECTIONS.map((d, i) => {
                  const on = vibes[key] === d;
                  return (
                    <button
                      key={d}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => setVibes(v => {
                        const next = { ...v };
                        if (on) delete next[key]; else next[key] = d;
                        return next;
                      })}
                      className={cn(
                        "min-h-11 rounded-xl px-1 text-sm font-semibold leading-tight transition-colors",
                        on ? "bg-foreground text-background shadow-sm" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {scale[i]}
                    </button>
                  );
                })}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="mt-5 flex gap-2">
        <Button type="button" variant="ghost" onClick={onSkip} className="h-14 rounded-2xl px-5 text-base">Skip</Button>
        <Button type="button" onClick={save} disabled={busy || (!answered && !Object.keys(initial).length)} className="h-14 flex-1 rounded-2xl text-base font-semibold">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Done"}
        </Button>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
    </div>
  );
}

function Summary({ who, name, mine, hasVibes, onEditOverall, onEditVibes }: {
  who: string;
  name: string;
  mine: MyFeedback;
  hasVibes: boolean;
  onEditOverall: () => void;
  onEditVibes: () => void;
}) {
  const take = SENTIMENT_OPTIONS.find(o => o.value === mine.overall?.sentiment);
  const vibes = (Object.entries(mine.vibes) as [VibeKey, VibeDirection][])
    .filter(([, d]) => d !== "just_right")
    .map(([k, d]) => VIBE_LABELS[k].summary[d === "more" ? 1 : 0]);
  const vibeLine = vibes.length ? vibes.join(" · ") : Object.keys(mine.vibes).length ? "Vibes just right" : null;

  return (
    <div>
      <p className="flex items-center gap-2 font-display text-[28px] leading-tight text-foreground">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-success text-white"><Check className="h-4 w-4" /></span>
        Thanks, {name}!
      </p>
      <p className="mt-1 text-sm text-muted-foreground">{who} will see your take. You can change it any time before the next version.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {take && (
          <EditChip onClick={onEditOverall} label="Change your take">
            <span aria-hidden>{take.emoji}</span> {take.label}
          </EditChip>
        )}
        {hasVibes && (
          <EditChip onClick={onEditVibes} label={vibeLine ? "Change your vibe check" : "Do the vibe check"}>
            {vibeLine ?? "Add a vibe check"}
          </EditChip>
        )}
      </div>
      <p className="mt-4 rounded-2xl bg-accent px-4 py-3 text-sm text-foreground">
        <span className="font-semibold">Want to go deeper?</span> React to any stop in the plan below.
      </p>
    </div>
  );
}

function EditChip({ children, onClick, label }: { children: ReactNode; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border bg-background px-4 py-2 text-left text-sm font-semibold text-foreground hover:border-foreground/40"
    >
      {children}
      <Pencil aria-hidden className="ml-1 h-3.5 w-3.5 text-muted-foreground" />
    </button>
  );
}

/** "2 of 5 have weighed in": first names only, never what anyone said. */
export function ParticipationLine({ status, you }: { status: Participation; you: string | null }) {
  const { weighedIn, joined, names } = status;
  const shown = names.slice(0, 4);
  const text = weighedIn === 0
    ? "Nobody has weighed in yet. Be the first!"
    : `${weighedIn} of ${Math.max(joined, weighedIn)} ${weighedIn === 1 && joined <= 1 ? "has" : "have"} weighed in`;
  return (
    <div className="mt-5 flex items-center gap-3 border-t border-border pt-4">
      {shown.length > 0 && (
        <div aria-hidden className="flex -space-x-2">
          {shown.map((n, i) => (
            <span
              key={i}
              className={cn(
                "flex h-8 w-8 items-center justify-center rounded-full border-2 border-card text-xs font-bold",
                n === you ? "bg-primary text-primary-foreground" : "bg-marigold text-foreground",
              )}
            >
              {n.slice(0, 1).toUpperCase()}
            </span>
          ))}
        </div>
      )}
      <div className="min-w-0 text-sm">
        <p className="font-semibold text-foreground">{text}</p>
        {names.length > 0 && <p className="truncate text-muted-foreground">{names.join(", ")}</p>}
      </div>
    </div>
  );
}

/** Love / Fine / Not for me under a stop. "Not for me" opens reasons and a note. */
export function StopReactionBar({ token, stopId, stopName, current, onChange }: {
  token: string;
  stopId: string;
  stopName: string;
  current: StopReaction | undefined;
  onChange: (next: FeedbackState) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reasons, setReasons] = useState<ReactionReason[]>(current?.reasons ?? []);
  const [note, setNote] = useState(current?.note ?? "");
  const [detailsOpen, setDetailsOpen] = useState(false);

  const send = async (reaction: Reaction | null, details?: { reasons: ReactionReason[]; note: string | null }) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await sendReaction(token, stopId, reaction, details));
      return true;
    } catch {
      setError(ERROR);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const pick = async (reaction: Reaction) => {
    if (busy) return;
    if (current?.reaction === reaction) {
      setDetailsOpen(false);
      await send(null);
      return;
    }
    const ok = await send(reaction, reaction === "not_for_me" ? { reasons, note: note.trim() || null } : undefined);
    if (ok) setDetailsOpen(reaction === "not_for_me");
  };

  const saveDetails = async () => {
    if (await send("not_for_me", { reasons, note: note.trim() || null })) setDetailsOpen(false);
  };

  const showDetails = current?.reaction === "not_for_me" && detailsOpen;

  return (
    <div className="mt-3 border-t border-border/50 pt-3">
      <div role="group" aria-label={`Your reaction to ${stopName}`} className="flex flex-wrap items-center gap-1.5">
        {REACTION_OPTIONS.map(o => {
          const on = current?.reaction === o.value;
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={on}
              disabled={busy}
              onClick={() => pick(o.value)}
              className={cn(
                "inline-flex min-h-9 items-center gap-1 rounded-full border px-3 text-xs font-semibold transition-colors disabled:opacity-60",
                on
                  ? o.value === "not_for_me"
                    ? "border-destructive/40 bg-destructive-soft text-destructive"
                    : "border-primary/40 bg-primary/10 text-foreground"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              <span aria-hidden>{o.emoji}</span>{o.label}
            </button>
          );
        })}
        {current?.reaction === "not_for_me" && !detailsOpen && (
          <button type="button" onClick={() => setDetailsOpen(true)} className="min-h-9 px-1 text-xs font-medium text-muted-foreground underline underline-offset-2">
            {current.reasons.length || current.note ? "Edit why" : "Say why"}
          </button>
        )}
      </div>
      {showDetails && (
        <div className="mt-3 space-y-3 rounded-2xl bg-muted/40 p-3">
          <p className="text-xs font-semibold text-foreground">What's the catch?</p>
          <div className="flex flex-wrap gap-1.5">
            {REASON_OPTIONS.map(r => {
              const on = reasons.includes(r.value);
              return (
                <button
                  key={r.value}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setReasons(rs => (on ? rs.filter(x => x !== r.value) : [...rs, r.value]))}
                  className={cn(
                    "min-h-9 rounded-full border px-3 text-xs font-semibold transition-colors",
                    on ? "border-foreground bg-foreground text-background" : "border-border bg-background text-foreground",
                  )}
                >
                  {r.label}
                </button>
              );
            })}
          </div>
          <Textarea
            aria-label={`Note about ${stopName}`}
            value={note}
            onChange={e => setNote(e.target.value)}
            maxLength={500}
            rows={2}
            placeholder="Anything else? (optional)"
            className="min-h-[56px] resize-none rounded-xl bg-background text-base"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setDetailsOpen(false)}>Later</Button>
            <Button type="button" size="sm" onClick={saveDetails} disabled={busy}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Save"}
            </Button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
    </div>
  );
}
