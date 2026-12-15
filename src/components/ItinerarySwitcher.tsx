import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { Loader2, MessageSquare } from "lucide-react";
import type { ItineraryVariant } from "@/pages/Index";
import { TripPhoto } from "@/components/TripPhoto";
import { momentsFor, variantCover, variantPlace } from "@/lib/tripPictures";
import { AddOptionCard, FindingOptionCard, PassOptionButton, type PassAction } from "@/components/TripOptionControls";

interface ItinerarySwitcherProps {
  variants: ItineraryVariant[];
  activeIndex: number;
  onSelect: (index: number) => void;
  loadingVariants: Record<string, boolean>;
  // In the side-by-side view no single trip is open, so none is marked.
  noneActive?: boolean;
  // Shaping the options (the organizer's own screen only; a shared trip's
  // viewer gets neither). Passing on one: swap it, remove it, or keep it
  // with a note for when it is written.
  onPass?: (index: number, action: PassAction, reason: string) => void;
  // Ask for one more option; absent when there is no room for another.
  onAdd?: (ask: string) => void;
  // Options being swapped for new ones, by id: their card holds the place.
  replacing?: Record<string, boolean>;
  // New options being found, each shown as a placeholder card.
  adding?: number;
}

/** One card per trip option: a photo of it, its name and where it goes. The
 *  photo is looked up from the option alone, so it shows before the trip is
 *  written; until it lands, or if none fits, the card shows the tagline. */
export function ItinerarySwitcher({
  variants,
  activeIndex,
  onSelect,
  loadingVariants,
  noneActive,
  onPass,
  onAdd,
  replacing = {},
  adding = 0,
}: ItinerarySwitcherProps) {
  // On a phone the cards scroll sideways: keep the open trip's card in view.
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = rowRef.current;
    const card = row?.children[activeIndex] as HTMLElement | undefined;
    if (!row || !card || row.scrollWidth <= row.clientWidth) return;
    row.scrollTo?.({ left: card.offsetLeft - row.offsetLeft, behavior: "smooth" });
  }, [activeIndex]);

  return (
    <div ref={rowRef} className="flex gap-2.5 overflow-x-auto pb-1 snap-x md:grid md:grid-cols-3 md:overflow-visible" style={{ scrollbarWidth: 'none' }}>
      {variants.map((variant, index) => {
        if (replacing[variant.id]) return <FindingOptionCard key={variant.id} label="Finding a new option…" />;
        const isActive = !noneActive && index === activeIndex;
        const isLoading = loadingVariants[variant.id];
        const hasContent = variant.content.length > 0;
        const place = variantPlace(variant);
        const cover = variantCover(variant);
        const coverAlt = momentsFor(variant.structuredData)?.find(m => m.photo === cover)?.title ?? place;

        return (
          <div key={variant.id} className="relative flex w-[72%] shrink-0 snap-start md:w-auto">
          <button
            onClick={() => onSelect(index)}
            aria-pressed={isActive}
            className={cn(
              "group flex w-full flex-col overflow-hidden rounded-xl border bg-card text-left transition-colors",
              isActive
                ? "border-foreground ring-1 ring-foreground"
                : "border-input hover:border-foreground"
            )}
          >
            <TripPhoto
              photo={cover}
              alt={coverAlt}
              width={800}
              credit={false}
              className="h-28 w-full md:h-36"
              fallback={
                <div className="flex h-28 w-full items-center bg-accent px-4 md:h-36">
                  {isLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                  ) : (
                    <p className="text-sm leading-snug text-muted-foreground line-clamp-3">{variant.tagline}</p>
                  )}
                </div>
              }
            />
            <div className="flex flex-col gap-0.5 px-3.5 py-3">
              <span className="flex items-center gap-2 text-[15px] font-medium text-foreground">
                <span className="text-base leading-none">{variant.emoji}</span>
                <span className="truncate">{variant.name}</span>
                {isLoading && hasContent && <Loader2 className="ml-auto h-3 w-3 shrink-0 animate-spin" />}
              </span>
              {place && <span className="truncate text-[13px] text-muted-foreground">{place}</span>}
              {variant.note && !hasContent && (
                <span className="mt-1 flex items-start gap-1.5 text-[13px] leading-snug text-foreground">
                  <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
                  <span className="line-clamp-2"><span className="sr-only">Your note: </span>{variant.note}</span>
                </span>
              )}
            </div>
          </button>
          {onPass && (
            <PassOptionButton
              name={variant.name}
              unbuilt={!hasContent && !isLoading}
              canRemove={variants.length > 1}
              onPass={(action, reason) => onPass(index, action, reason)}
              className="absolute right-0.5 top-0.5"
            />
          )}
          </div>
        );
      })}
      {Array.from({ length: adding }, (_, i) => <FindingOptionCard key={`adding-${i}`} />)}
      {onAdd && <AddOptionCard onAdd={onAdd} />}
    </div>
  );
}
