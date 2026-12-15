import { useState } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { composeReason, PASS_REASONS } from "@/lib/tripOptions";

export type PassAction = "replace" | "remove" | "note";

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
 * The ✕ on a trip option's card. Opens a short "why not?" (optional), then
 * swaps the option for a new one steered by the answer, removes it, or, for
 * an option not written yet, keeps it and plans it with the answer in mind.
 */
export function PassOptionButton({ name, unbuilt, canRemove, onPass, className }: PassOptionButtonProps) {
  const [open, setOpen] = useState(false);
  const [chips, setChips] = useState<string[]>([]);
  const [text, setText] = useState("");

  const reset = () => { setChips([]); setText(""); };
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
          title="Not feeling this one?"
          className={cn("flex h-11 w-11 items-center justify-center", className)}
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-full border border-input bg-card/95 text-foreground shadow-sm transition-colors hover:border-foreground">
            <X className="h-3.5 w-3.5" />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={16} className="w-80 max-w-[calc(100vw-2rem)] space-y-3 rounded-2xl border-input bg-card p-4">
        <div className="space-y-0.5">
          <p className="text-[15px] font-medium text-foreground">Not feeling {name}?</p>
          <p className="text-[13px] leading-snug text-muted-foreground">
            Say why, if you like, and the next idea will steer clear of it.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Reasons">
          {PASS_REASONS.map(chip => {
            const on = chips.includes(chip);
            return (
              <button
                key={chip}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(chip)}
                className={cn(
                  "min-h-9 rounded-full border px-3 text-[13px] transition-colors",
                  on ? "border-foreground bg-foreground text-background" : "border-input text-foreground hover:border-foreground",
                )}
              >
                {chip}
              </button>
            );
          })}
        </div>
        <Textarea
          value={text}
          onChange={e => setText(e.target.value)}
          maxLength={300}
          rows={2}
          aria-label="What's not right about it?"
          placeholder={unbuilt ? "e.g. too cold that time of year, or less driving please" : "e.g. too cold that time of year"}
          className="min-h-[64px] resize-none rounded-xl bg-card text-sm"
        />
        <div className="space-y-1.5">
          <Button type="button" className="h-11 w-full" onClick={() => finish("replace")}>
            Swap for a new option
          </Button>
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            {canRemove && (
              <button
                type="button"
                onClick={() => finish("remove")}
                className="min-h-11 text-sm font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                Just remove it
              </button>
            )}
            {unbuilt && (
              <button
                type="button"
                disabled={!text.trim()}
                onClick={() => finish("note")}
                title={text.trim() ? undefined : "Write what to change first"}
                className="min-h-11 text-sm font-medium text-primary underline underline-offset-4 hover:text-foreground disabled:text-muted-foreground disabled:no-underline disabled:opacity-60"
              >
                Keep it, with that change
              </button>
            )}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

interface AddOptionCardProps {
  onAdd: (ask: string) => void;
}

/** The last card in the row: asks for one more option, optionally saying what kind. */
export function AddOptionCard({ onAdd }: AddOptionCardProps) {
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState("");
  const submit = () => {
    onAdd(ask.trim());
    setOpen(false);
    setAsk("");
  };
  return (
    <Popover open={open} onOpenChange={o => { setOpen(o); if (!o) setAsk(""); }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex min-h-[10rem] w-[72%] shrink-0 snap-start flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-input px-4 py-4 text-center text-muted-foreground transition-colors hover:border-foreground hover:text-foreground md:min-h-[4.5rem] md:w-auto"
        >
          <Plus className="h-4 w-4" />
          <span className="text-[15px] font-medium text-foreground">Add an option</span>
          <span className="text-[13px]">Another way to do this trip</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="center" collisionPadding={16} className="w-80 max-w-[calc(100vw-2rem)] space-y-3 rounded-2xl border-input bg-card p-4">
        <form className="space-y-3" onSubmit={e => { e.preventDefault(); submit(); }}>
          <div className="space-y-0.5">
            <p className="text-[15px] font-medium text-foreground">Add an option</p>
            <p className="text-[13px] leading-snug text-muted-foreground">
              Anything in particular? Leave it blank for a surprise.
            </p>
          </div>
          <Textarea
            value={ask}
            onChange={e => setAsk(e.target.value)}
            maxLength={300}
            rows={2}
            aria-label="What should the new option be?"
            placeholder="e.g. somewhere warm with beaches, or a shorter flight"
            className="min-h-[64px] resize-none rounded-xl bg-card text-sm"
            onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }}
          />
          <Button type="submit" className="h-11 w-full">Suggest one</Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** Holds a card's place while a new option is found. */
export function FindingOptionCard({ label = "Finding another option…" }: { label?: string }) {
  return (
    <div
      role="status"
      className="flex min-h-[10rem] w-[72%] shrink-0 snap-start flex-col items-center justify-center gap-2 rounded-xl border border-input bg-accent px-4 py-4 text-center md:min-h-[4.5rem] md:w-auto"
    >
      <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      <span className="text-[13px] text-muted-foreground">{label}</span>
    </div>
  );
}
