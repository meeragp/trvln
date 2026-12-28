import { useId, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import type { AssumptionGroup } from "@/lib/assumptions";

// Ticked notes are kept on this device, by trip and wording: a note an edit
// rewrites is a new thing to check.
const STORE_KEY = "trvln:checked-notes";
const MAX_STORED = 300;

const readChecked = (): string[] => {
  try {
    const stored = JSON.parse(window.localStorage.getItem(STORE_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

interface Props {
  groups: AssumptionGroup[];
  /** Tells one trip's ticked notes from another's. */
  tripName: string;
  /** Days that carry notes of their own. */
  noteDays: { dayIdx: number; dayNumber: number }[];
  onOpenDay: (dayIdx: number) => void;
}

/** Trip-wide notes. Only what the traveler has to confirm is a warning, each
 *  to tick off; the rest is plain reading. */
export function BeforeYouGo({ groups, tripName, noteDays, onOpenDay }: Props) {
  const id = useId();
  const [checked, setChecked] = useState(readChecked);
  if (groups.length === 0) return null;
  const toConfirm = groups.find(g => g.id === "check");
  const rest = groups.filter(g => g.id !== "check");

  const toggle = (key: string, on: boolean) => {
    // Read again first: another trip may be open in another tab.
    const others = readChecked().filter(k => k !== key);
    const next = on ? [...others, key].slice(-MAX_STORED) : others;
    setChecked(next);
    try { window.localStorage.setItem(STORE_KEY, JSON.stringify(next)); } catch { /* private mode */ }
  };

  return (
    <div>
      <h4 className="mb-3 text-base font-bold text-foreground">Before you go</h4>
      <div className="space-y-3">
        {toConfirm && (
          <div className="rounded-xl border border-warning/30 bg-warning-soft p-4">
            <p className="flex items-center gap-2 text-sm font-semibold text-warning">
              <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
              {toConfirm.label}
            </p>
            <ul className="mt-1">
              {toConfirm.items.map((note, i) => {
                const key = `${tripName}|${note}`;
                const done = checked.includes(key);
                return (
                  <li key={note}>
                    <label htmlFor={`${id}-${i}`} className="flex min-h-11 cursor-pointer items-start gap-3 py-2 text-sm leading-relaxed">
                      <Checkbox
                        id={`${id}-${i}`}
                        checked={done}
                        onCheckedChange={on => toggle(key, on === true)}
                        className="mt-[3px] rounded-[4px] border-warning data-[state=checked]:bg-warning data-[state=checked]:text-background"
                      />
                      <span className={cn(done ? "text-muted-foreground line-through" : "text-foreground")}>{note}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {(rest.length > 0 || noteDays.length > 0) && (
          <div className="space-y-4 rounded-xl border border-border/60 p-4">
            {rest.map(group => (
              <div key={group.id}>
                <p className="mb-1.5 text-sm font-semibold text-foreground">{group.label}</p>
                <ul className="list-disc space-y-1.5 pl-4 text-sm leading-relaxed text-muted-foreground marker:text-muted-foreground/60">
                  {group.items.map(note => <li key={note}>{note}</li>)}
                </ul>
              </div>
            ))}
            {noteDays.length > 0 && (
              <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
                <span>More notes are on the days they apply to:</span>
                {noteDays.map(d => (
                  <button
                    key={d.dayIdx}
                    type="button"
                    onClick={() => onOpenDay(d.dayIdx)}
                    className="font-semibold text-foreground underline underline-offset-2 hover:no-underline"
                  >
                    Day {d.dayNumber}
                  </button>
                ))}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
