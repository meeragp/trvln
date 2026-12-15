import { useState } from "react";
import { cn } from "@/lib/utils";

/** A small overlapping stack of the traveler's inspiration pictures. A
 *  picture that fails to load drops out rather than leave a broken frame. */
export function InspirationStack({ thumbs, className }: { thumbs: string[]; className?: string }) {
  const [failed, setFailed] = useState<string[]>([]);
  const shown = thumbs.filter(t => !failed.includes(t));
  if (shown.length === 0) return null;
  return (
    <div className={cn("flex shrink-0", className)} aria-hidden="true">
      {shown.map((src, i) => (
        <img
          key={src}
          src={src}
          alt=""
          loading="lazy"
          onError={() => setFailed(f => [...f, src])}
          className={cn(
            "h-11 w-11 rounded-lg object-cover ring-2 ring-background bg-muted",
            i > 0 && "-ml-4",
          )}
          style={{ zIndex: shown.length - i }}
        />
      ))}
    </div>
  );
}

const LONG_WISH = 140;

/** The traveler's own words for the trip, in the wish serif, so the options
 *  below read as answers to it. A long wish shows two lines and opens in full
 *  on a tap. */
export function TripWish({ wish, thumbs }: { wish: string; thumbs: string[] }) {
  const [open, setOpen] = useState(false);
  if (!wish && thumbs.length === 0) return null;
  const long = wish.length > LONG_WISH;
  return (
    <div className="flex items-center gap-3">
      <InspirationStack thumbs={thumbs} />
      {wish && (
        long ? (
          <button
            type="button"
            onClick={() => setOpen(o => !o)}
            aria-expanded={open}
            title={open ? undefined : wish}
            className={cn(
              "min-w-0 text-left font-display text-xl leading-snug text-foreground",
              !open && "line-clamp-2",
            )}
          >
            “{wish}”
          </button>
        ) : (
          <p className="min-w-0 font-display text-xl leading-snug text-foreground">“{wish}”</p>
        )
      )}
    </div>
  );
}
