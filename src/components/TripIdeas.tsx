import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { TripIdea } from "@/types/itinerary";

interface Props {
  ideas: TripIdea[];
  /** Works an idea into the plan. Absent where the trip can't be edited. */
  onApply?: (idea: TripIdea) => void;
  /** The trip is being rewritten, so no other idea can be applied yet. */
  isUpdating?: boolean;
}

/** What the plan left out, right under its summary, each a tap from going in. */
export function TripIdeas({ ideas, onApply, isUpdating }: Props) {
  // The idea being worked into the plan, until that edit finishes or fails.
  const [applying, setApplying] = useState<string | null>(null);
  useEffect(() => {
    if (!isUpdating) setApplying(null);
  }, [isUpdating]);

  return (
    <div>
      <h4 className="text-base font-bold text-foreground">Also consider</h4>
      <p className="mt-1 text-sm text-muted-foreground">
        A few things we left out of this plan.{onApply && " Apply any you'd rather have, and we'll rework the trip around it."}
      </p>
      <ul className="mt-3 divide-y divide-border/60 border-y border-border/60">
        {ideas.map((idea, i) => (
          <li key={i} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
            <div className="min-w-0 text-sm leading-relaxed">
              {idea.url ? (
                <a href={idea.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-foreground underline-offset-2 hover:underline">{idea.title}</a>
              ) : (
                <p className="font-semibold text-foreground">{idea.title}</p>
              )}
              <p className="text-muted-foreground">{idea.description}</p>
            </div>
            {onApply && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isUpdating}
                onClick={() => {
                  setApplying(idea.title);
                  onApply(idea);
                }}
                aria-label={`Apply it: ${idea.title}`}
                className="min-h-11 shrink-0 self-start sm:self-center"
              >
                {isUpdating && applying === idea.title
                  ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Applying…</>
                  : "Apply it"}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
