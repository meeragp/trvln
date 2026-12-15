import { useEffect, useRef, useState, type FormEvent } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { IDEA_SOURCES } from "@/lib/feedbackLabels";
import { addIdea, linkKey, myIdeas, removeIdea, type LinkTarget, type MyIdea } from "@/lib/groupFeedback";

// Ideas: a friend pastes a TikTok, an Instagram post, a Google Maps pin, any
// link, a sentence with a link in it, or just types a place. It's read in the
// background (the card shows that) and goes to the organizer's revision as a
// possible swap or addition. Only this person sees their ideas here.

const ERROR = "That didn't save. Try again?";
const PLACEHOLDER = "Paste a TikTok, Instagram or Maps link, or type a place";
const POLL_MS = 3000;
const POLL_MAX = 40;

/** Polls while any idea is still being read, then stops. */
export function useIdeaPolling(link: LinkTarget, ideas: MyIdea[], onIdeas: (ideas: MyIdea[]) => void) {
  const pending = ideas.some(i => i.status === "pending");
  const polls = useRef(0);
  const latest = useRef(onIdeas);
  latest.current = onIdeas;
  // A whole-trip link's target is rebuilt each render; poll on what it names.
  const key = linkKey(link);
  const target = useRef(link);
  target.current = link;
  useEffect(() => {
    if (!pending) {
      polls.current = 0;
      return;
    }
    if (polls.current >= POLL_MAX) return;
    const timer = window.setTimeout(async () => {
      polls.current++;
      try {
        latest.current((await myIdeas(target.current)).ideas);
      } catch {
        /* try again on the next tick */
      }
    }, POLL_MS);
    return () => window.clearTimeout(timer);
  }, [key, pending, ideas]);
}

/** The paste box: one field, Enter or the button sends it. */
function IdeaInput({ link, stopId, autoFocus, onIdeas, onDone, compact }: {
  link: LinkTarget;
  stopId?: string;
  autoFocus?: boolean;
  onIdeas: (ideas: MyIdea[]) => void;
  onDone?: () => void;
  compact?: boolean;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      onIdeas((await addIdea(link, text, stopId ? { stopId } : {})).ideas);
      setText("");
      onDone?.();
    } catch (err) {
      const code = (err as { code?: string }).code;
      setError(code === "too_many_ideas" ? "That's 5 ideas: remove one to add another."
        : code === "invalid_idea" ? "Paste a link or type a place's name."
        : ERROR);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-1.5">
      <div className="flex gap-2">
        <input
          aria-label={stopId ? "Your idea instead" : "Your idea"}
          value={text}
          onChange={e => setText(e.target.value)}
          autoFocus={autoFocus}
          maxLength={600}
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          placeholder={compact ? "Link or place name" : PLACEHOLDER}
          className={cn(
            "min-w-0 flex-1 rounded-xl border border-input bg-background px-3 text-base text-foreground placeholder:text-muted-foreground",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            compact ? "h-10" : "h-11",
          )}
        />
        <Button type="submit" disabled={!text.trim() || busy} className={cn("shrink-0 rounded-xl", compact ? "h-10" : "h-11")}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Add"}
        </Button>
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </form>
  );
}

/** One of your ideas: what it is, what we made of it, and a way to take it back. */
export function IdeaRow({ link, idea, organizer, onIdeas }: {
  link: LinkTarget;
  idea: MyIdea;
  organizer: string | null;
  onIdeas: (ideas: MyIdea[]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);
  const source = IDEA_SOURCES[idea.kind];
  const remove = async () => {
    setBusy(true);
    try {
      onIdeas((await removeIdea(link, idea.id)).ideas);
    } catch {
      setBusy(false);
    }
  };
  const detail = idea.status === "pending" ? source.reading
    : idea.status === "error" ? `Couldn't read that one. ${organizer ?? "The organizer"} still gets the link.`
    : idea.summary ?? (idea.kind === "place" ? null : `From ${source.name}`);

  return (
    <li className="flex items-center gap-3 py-2.5">
      <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-muted text-lg" aria-hidden>
        {idea.thumbnailUrl && !thumbFailed
          ? <img src={idea.thumbnailUrl} alt="" className="h-full w-full object-cover" onError={() => setThumbFailed(true)} />
          : source.emoji}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-foreground">
          {idea.status === "pending" && idea.kind !== "place" ? source.name : idea.label}
        </p>
        <p className={cn("truncate text-xs", idea.status === "error" ? "text-destructive" : "text-muted-foreground")}>
          {idea.status === "pending" && <Loader2 className="mr-1 inline h-3 w-3 animate-spin align-[-2px]" />}
          {idea.stopName ? `Instead of ${idea.stopName}` : null}
          {idea.stopName && detail ? " · " : null}
          {detail}
        </p>
      </div>
      <button
        type="button"
        onClick={remove}
        disabled={busy}
        aria-label={`Remove ${idea.label}`}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />}
      </button>
    </li>
  );
}

/** "Got a spot in mind?": ideas for the whole trip, plus a list of all yours. */
export function IdeasCard({ link, organizer, ideas, onIdeas }: {
  link: LinkTarget;
  organizer: string | null;
  ideas: MyIdea[];
  onIdeas: (ideas: MyIdea[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const who = organizer ?? "the organizer";
  return (
    <section aria-label="Your ideas" className="mx-3 mt-3 rounded-3xl bg-card px-5 py-4 border border-border/60 shadow-medium">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-lg leading-tight text-foreground">Got a spot in mind?</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Drop a TikTok, a Maps pin or any link. {who.charAt(0).toUpperCase() + who.slice(1)} can work it into the plan.
          </p>
        </div>
        {!open && ideas.length < 5 && (
          <Button type="button" variant="outline" size="sm" className="h-9 shrink-0 rounded-full" onClick={() => setOpen(true)}>
            <Plus className="mr-1 h-3.5 w-3.5" />Add
          </Button>
        )}
      </div>
      {open && (
        <div className="mt-3">
          <IdeaInput link={link} autoFocus onIdeas={onIdeas} onDone={() => setOpen(false)} />
        </div>
      )}
      {ideas.length > 0 && (
        <ul className="mt-2 divide-y divide-border/60">
          {ideas.map(i => <IdeaRow key={i.id} link={link} idea={i} organizer={organizer} onIdeas={onIdeas} />)}
        </ul>
      )}
    </section>
  );
}

/** Inside "Not for me": a place to say what would be better instead. */
export function InsteadIdea({ link, stopId, ideas, onIdeas }: {
  link: LinkTarget;
  stopId: string;
  ideas: MyIdea[];
  onIdeas: (ideas: MyIdea[]) => void;
}) {
  const mine = ideas.filter(i => i.stopId === stopId);
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-semibold text-foreground">Got something better? <span className="font-normal text-muted-foreground">(optional)</span></p>
      {mine.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {mine.map(i => (
            <li key={i.id} className="inline-flex max-w-full items-center gap-1 rounded-full bg-background px-3 py-1 text-xs font-medium text-foreground">
              <span aria-hidden>{IDEA_SOURCES[i.kind].emoji}</span>
              <span className="truncate">{i.status === "pending" ? IDEA_SOURCES[i.kind].reading : i.label}</span>
            </li>
          ))}
        </ul>
      )}
      {mine.length < 2 && <IdeaInput link={link} stopId={stopId} onIdeas={onIdeas} compact />}
    </div>
  );
}
