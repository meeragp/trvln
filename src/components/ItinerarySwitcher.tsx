import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { ChevronLeft, ChevronRight, CircleCheck, Clock, Loader2 } from "lucide-react";
import type { ItineraryVariant } from "@/pages/Index";
import { TripPhoto } from "@/components/TripPhoto";
import { momentsFor, variantCover, variantPlace } from "@/lib/tripPictures";
import { AddOptionButton, FindingOptionCard, PassOptionButton, type PassAction } from "@/components/TripOptionControls";

interface ItinerarySwitcherProps {
  variants: ItineraryVariant[];
  activeIndex: number;
  onSelect: (index: number) => void;
  loadingVariants: Record<string, boolean>;
  // Options written but not opened yet, by id. Given on the organizer's own
  // screen, where each card also says whether its plan is waiting or ready;
  // a shared trip's viewer sees neither.
  unopened?: Record<string, boolean>;
  // In the side-by-side view no single trip is open, so none is marked.
  noneActive?: boolean;
  // Shaping the options (the organizer's own screen only; a shared trip's
  // viewer gets neither). Passing on one: swap it, remove it, or keep it
  // with a note for when it is written.
  onPass?: (index: number, action: PassAction, reason: string) => void;
  // Options being swapped for new ones, by id: their card holds the place.
  replacing?: Record<string, boolean>;
  // New options being found, each shown as a placeholder card.
  adding?: number;
  // Asking for one more: a small + at the end of the row. Left out at the cap.
  onAdd?: (ask: string) => void;
  // A short note under a card, by variant id ("★ Your pick").
  marks?: Record<string, string>;
}

/** One card per trip option: a photo of it, its name and where it goes. The
 *  photo is looked up from the option alone, so it shows before the trip is
 *  written; until it lands, or if none fits, the card shows the tagline. */
export function ItinerarySwitcher({
  variants,
  activeIndex,
  onSelect,
  loadingVariants,
  unopened,
  noneActive,
  onPass,
  replacing = {},
  adding = 0,
  onAdd,
  marks,
}: ItinerarySwitcherProps) {
  // The cards sit in one row that scrolls sideways: keep the open trip's
  // card in view.
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = rowRef.current;
    const card = row?.children[activeIndex] as HTMLElement | undefined;
    if (!row || !card || row.scrollWidth <= row.clientWidth) return;
    row.scrollTo?.({ left: card.offsetLeft - row.offsetLeft, behavior: "smooth" });
  }, [activeIndex]);

  // On a wider screen three cards fit across. Past three, each is a little
  // narrower so the next one peeks in, and arrows scroll the row for anyone
  // without a trackpad. The + ends the row, so three cards leave room for it.
  const count = variants.length + adding;
  const cardWidth = count > 3
    ? "w-[72%] md:w-[30%]"
    : onAdd
      ? "w-[72%] md:w-[calc((100%-3*0.625rem-1.75rem)/3)]"
      : "w-[72%] md:w-[calc((100%-1.25rem)/3)]";
  const [canScroll, setCanScroll] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;
    const left = row.scrollLeft > 1;
    const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
    setCanScroll(c => (c.left === left && c.right === right ? c : { left, right }));
  }, []);
  useEffect(() => {
    measure();
    const row = rowRef.current;
    if (!row || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [measure, count]);
  const scrollBy = (direction: 1 | -1) => {
    const row = rowRef.current;
    if (!row) return;
    row.scrollBy?.({ left: direction * row.clientWidth * 0.9, behavior: "smooth" });
  };
  const arrow = "absolute top-1/2 z-10 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-input bg-card/95 text-foreground shadow-medium backdrop-blur-sm transition-colors hover:border-foreground md:flex";

  const statusIcon = "ml-auto h-4 w-4 shrink-0";

  return (
    <div className="relative">
    {canScroll.left && (
      <button type="button" aria-label="Scroll to earlier options" onClick={() => scrollBy(-1)} className={cn(arrow, "-left-3")}>
        <ChevronLeft className="h-4 w-4" />
      </button>
    )}
    {canScroll.right && (
      <button type="button" aria-label="Scroll to more options" onClick={() => scrollBy(1)} className={cn(arrow, "-right-3")}>
        <ChevronRight className="h-4 w-4" />
      </button>
    )}
    <div ref={rowRef} onScroll={measure} className="group/options flex gap-2.5 overflow-x-auto p-px pb-1 snap-x" style={{ scrollbarWidth: 'none' }}>
      {variants.map((variant, index) => {
        if (replacing[variant.id]) return <FindingOptionCard key={variant.id} label="Finding a new option…" className={cardWidth} />;
        const isActive = !noneActive && index === activeIndex;
        const isLoading = loadingVariants[variant.id];
        const hasContent = variant.content.length > 0;
        const place = variantPlace(variant);
        const cover = variantCover(variant);
        const coverAlt = momentsFor(variant.structuredData)?.find(m => m.photo === cover)?.title ?? place;

        return (
          <div key={variant.id} className={cn("group/option relative flex shrink-0 snap-start", cardWidth)}>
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
                  <p className="text-sm leading-snug text-muted-foreground line-clamp-3">{variant.tagline}</p>
                </div>
              }
            />
            <div className="flex flex-col gap-0.5 px-3.5 py-3">
              <span className="flex items-center gap-2 text-[15px] font-medium text-foreground">
                <span className="text-base leading-none">{variant.emoji}</span>
                <span className="truncate">{variant.name}</span>
                {isLoading ? (
                  <Loader2 role="img" aria-label="Planning this trip" className={cn(statusIcon, "animate-spin text-muted-foreground")} />
                ) : unopened && !hasContent ? (
                  <Clock role="img" aria-label="Not planned yet" className={cn(statusIcon, "text-muted-foreground")} />
                ) : unopened?.[variant.id] && !isActive ? (
                  <CircleCheck role="img" aria-label="Ready to open" className={cn(statusIcon, "text-primary")} />
                ) : null}
              </span>
              {place && <span className="truncate text-[13px] text-muted-foreground">{place}</span>}
              {variant.note && !hasContent && (
                <span className="line-clamp-2 text-[13px] leading-snug text-foreground">
                  <span className="sr-only">Your note: </span>“{variant.note}”
                </span>
              )}
              {marks?.[variant.id] && <span className="truncate text-[13px] font-semibold text-primary">{marks[variant.id]}</span>}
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
      {Array.from({ length: adding }, (_, i) => <FindingOptionCard key={`adding-${i}`} className={cardWidth} />)}
      {onAdd && <AddOptionButton onAdd={onAdd} className="shrink-0 self-center" />}
    </div>
    </div>
  );
}
