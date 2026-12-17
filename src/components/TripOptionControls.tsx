import { useState, type ReactNode } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { composeReason, PASS_REASONS } from "@/lib/tripOptions";

export type PassAction = "replace" | "remove" | "note";

const POPOVER = "w-80 max-w-[calc(100vw-2rem)] rounded-2xl border-input bg-card p-4";

// The form's option style (see TripInputForm's optionClass), a size down.
const reasonClass = (on: boolean) => cn(
  "min-h-9 rounded-xl border px-3 text-[13px] transition-colors",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
  on ? "border-foreground bg-foreground text-background font-medium" : "border-input text-foreground hover:border-foreground",
);

const linkClass = "min-h-11 text-sm font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground";

interface PassOptionButtonProps {
  name: string;
  // Not written yet: the traveler can keep it and say what to change first.
  unbuilt: boolean;
  // The last option can be swapped but not removed.
  canRemove: boolean;
  onPass: (action: PassAction, reason: string) => void;
  className?: string;
}

/**
 * The ✕ on a trip option's card. Asks why not, in one tap if they like (or
 * in their words, behind "Something else"), then swaps the option for a new
 * one steered by the answer, or removes it. What they type about an option
 * not written yet can instead be kept as a note for when it is.
 */
export function PassOptionButton({ name, unbuilt, canRemove, onPass, className }: PassOptionButtonProps) {
  const [open, setOpen] = useState(false);
  const [chips, setChips] = useState<string[]>([]);
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");

  const reset = () => { setChips([]); setWriting(false); setText(""); };
  const finish = (action: PassAction) => {
    onPass(action, action === "note" ? text.trim() : composeReason(chips, text));
    setOpen(false);
    reset();
  };
  const toggle = (chip: string) =>
    setChips(prev => (prev.includes(chip) ? prev.filter(c => c !== chip) : [...prev, chip]));

  return (
    <Popover open={open} onOpenChange={o => { setOpen(o); if (!o) reset(); }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Not feeling ${name}?`}
          className={cn(
            "flex h-11 w-11 items-center justify-center transition-opacity",
            // With a mouse, only on the card being looked at.
            "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/option:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100",
            className,
          )}
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-full border border-input bg-card text-foreground transition-colors hover:border-foreground">
            <X className="h-3.5 w-3.5" />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={16} className={cn(POPOVER, "space-y-3")}>
        <p className="text-[15px] font-medium text-foreground">Not feeling {name}?</p>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Why not? (optional)">
          {PASS_REASONS.map(chip => (
            <button key={chip} type="button" aria-pressed={chips.includes(chip)} onClick={() => toggle(chip)} className={reasonClass(chips.includes(chip))}>
              {chip}
            </button>
          ))}
          <button type="button" aria-pressed={writing} onClick={() => setWriting(w => !w)} className={reasonClass(writing)}>
            Something else
          </button>
        </div>
        {writing && (
          <div>
            <Input
              autoFocus
              value={text}
              onChange={e => setText(e.target.value)}
              maxLength={300}
              aria-label="In your words"
              placeholder="In your words"
              className="h-11 rounded-xl bg-card"
              onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); finish("replace"); } }}
            />
            {unbuilt && text.trim() && (
              <button type="button" onClick={() => finish("note")} className={cn(linkClass, "-mb-2 text-primary hover:text-foreground")}>
                Keep it, with this change
              </button>
            )}
          </div>
        )}
        <div className="flex items-center gap-4">
          <Button type="button" className="h-11 px-5" onClick={() => finish("replace")}>
            Swap for another
          </Button>
          {canRemove && (
            <button type="button" onClick={() => finish("remove")} className={linkClass}>
              Remove
            </button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

interface AddOptionProps {
  onAdd: (ask: string) => void;
  // What opens it.
  children: ReactNode;
  align?: "start" | "end";
}

/** Asks for one more option, optionally saying what kind. */
export function AddOption({ onAdd, children, align = "start" }: AddOptionProps) {
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState("");
  const submit = () => {
    onAdd(ask.trim());
    setOpen(false);
    setAsk("");
  };
  return (
    <Popover open={open} onOpenChange={o => { setOpen(o); if (!o) setAsk(""); }}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align={align} collisionPadding={16} className={POPOVER}>
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); submit(); }}>
          <Input
            autoFocus
            value={ask}
            onChange={e => setAsk(e.target.value)}
            maxLength={300}
            aria-label="Anything in particular?"
            placeholder="Anything in particular?"
            className="h-11 min-w-0 flex-1 rounded-xl bg-card"
          />
          <Button type="submit" className="h-11 px-5">Add</Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The small + after the last option, for one more. Like the cards' ✕, with a
 * mouse it shows only while the options are hovered (the row is
 * group/options); on a touch screen it's always there.
 */
export function AddOptionButton({ onAdd, className }: { onAdd: (ask: string) => void; className?: string }) {
  return (
    <AddOption onAdd={onAdd} align="end">
      <button
        type="button"
        aria-label="Add another option"
        title="Add another option"
        className={cn(
          "flex h-11 w-7 items-center justify-center transition-opacity",
          "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/options:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100",
          className,
        )}
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-full border border-input bg-card text-foreground transition-colors hover:border-foreground">
          <Plus className="h-3.5 w-3.5" />
        </span>
      </button>
    </AddOption>
  );
}

/** Holds a card's place while a new option is found. */
export function FindingOptionCard({ label = "Finding another option…", className }: { label?: string; className?: string }) {
  return (
    <div
      role="status"
      className={cn(
        "flex min-h-[10rem] w-[72%] shrink-0 snap-start flex-col items-center justify-center gap-2 rounded-xl border border-input bg-accent px-4 py-4 text-center md:min-h-[4.5rem]",
        className,
      )}
    >
      <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      <span className="text-[13px] text-muted-foreground">{label}</span>
    </div>
  );
}
