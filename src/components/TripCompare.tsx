import { totalLabel } from "@/lib/budgetTotals";
import { Loader2 } from "lucide-react";
import type { ItineraryVariant } from "@/pages/Index";
import { MomentArt } from "@/components/MomentArt";
import { TripPhoto } from "@/components/TripPhoto";
import { momentsFor, variantPlace } from "@/lib/tripPictures";

interface TripCompareProps {
  variants: ItineraryVariant[];
  loadingVariants: Record<string, boolean>;
  // Opens one trip; for a trip not written yet this also starts it.
  onOpen: (index: number) => void;
  // A shared trip's viewer cannot start a trip that was never written.
  readOnly?: boolean;
}

/**
 * The trip options side by side, by their signature moments: what each one
 * shows the traveler, and what each moment asks of them. Nothing here is new
 * to read: it is each trip's own overview, set next to the others. Whether a
 * hard morning is worth the view is the traveler's call, so nothing is scored.
 */
export function TripCompare({ variants, loadingVariants, onOpen, readOnly }: TripCompareProps) {
  return (
    <div className="grid gap-4 md:grid-cols-3 md:items-start">
      {variants.map((variant, index) => {
        const data = variant.structuredData;
        const moments = momentsFor(data);
        const isLoading = loadingVariants[variant.id];
        const facts = data ? [data.summary.duration, totalLabel(data.summary.totalBudget, data.budget?.perPerson, null)].filter(Boolean).join(" · ") : "";
        return (
          <section key={variant.id} className="flex flex-col gap-4 rounded-2xl bg-card p-5 shadow-medium" aria-labelledby={`compare-${variant.id}`}>
            <div className="space-y-1">
              <h3 id={`compare-${variant.id}`} className="font-display text-2xl leading-tight text-foreground">
                {variant.emoji} {variant.name}
              </h3>
              <p className="text-[13px] text-muted-foreground">
                {[variantPlace(variant), facts].filter(Boolean).join(" · ")}
              </p>
            </div>

            {moments ? (
              <ul className="space-y-3">
                {moments.map((m, i) => (
                  <li key={i} className="flex items-start gap-3">
                    <TripPhoto
                      photo={m.photo}
                      alt={m.title}
                      width={400}
                      credit={false}
                      className="h-[72px] w-24 shrink-0 rounded-lg"
                      fallback={<MomentArt title={m.title} size="sm" className="h-[72px] w-24 shrink-0 rounded-lg" />}
                    />
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-sm font-medium leading-snug text-foreground">{m.title}</p>
                      {m.effort && <p className="text-xs leading-snug text-muted-foreground">{m.effort}</p>}
                    </div>
                  </li>
                ))}
              </ul>
            ) : data ? (
              <ul className="space-y-2">
                {data.summary.highlights.map((h, i) => (
                  <li key={i} className="flex items-start gap-2.5 text-sm leading-relaxed text-foreground">
                    <span className="font-bold leading-6">+</span>
                    <span>{h}</span>
                  </li>
                ))}
              </ul>
            ) : isLoading ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Planning this trip…
              </p>
            ) : (
              <p className="text-sm leading-relaxed text-muted-foreground">{variant.tagline}</p>
            )}

            {(data || !readOnly) && (
              <button
                type="button"
                onClick={() => onOpen(index)}
                className="inline-flex min-h-11 items-center self-start text-sm font-medium text-primary underline underline-offset-4 hover:text-foreground"
              >
                {data ? "Open this trip" : isLoading ? "Watch it come together" : "Plan this trip"}
              </button>
            )}
          </section>
        );
      })}
    </div>
  );
}
