import { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";
import type { InspirationItem } from "@/lib/tripPrompt";

const LONG_WISH = 140;

/** What the traveler asked for, above the options that answer it: their own
 *  words in the wish serif, then the posts and pictures they dropped in, each
 *  saying what it is and opening the post it came from. */
export function TripWish({ wish, inspiration }: { wish: string; inspiration: InspirationItem[] }) {
  const [open, setOpen] = useState(false);
  if (!wish && inspiration.length === 0) return null;
  const long = wish.length > LONG_WISH;
  return (
    <div className="space-y-4 pb-2">
      {wish && (
        long ? (
          <button
            type="button"
            onClick={() => setOpen(o => !o)}
            aria-expanded={open}
            title={open ? undefined : wish}
            className={cn(
              "block text-left font-display text-xl leading-snug text-foreground",
              !open && "line-clamp-2",
            )}
          >
            “{wish}”
          </button>
        ) : (
          <p className="font-display text-xl leading-snug text-foreground">“{wish}”</p>
        )
      )}
      {inspiration.length > 0 && (
        <section aria-label="Your inspiration">
          <h3 className="font-body text-sm text-muted-foreground">Your inspiration</h3>
          <ul className="-mx-1 mt-2 flex gap-2 overflow-x-auto px-1 pb-1">
            {inspiration.map(item => <InspirationTile key={item.thumb} item={item} />)}
          </ul>
        </section>
      )}
    </div>
  );
}

/** One post or picture: its frame, a name, and where it is or who posted it. */
function InspirationTile({ item }: { item: InspirationItem }) {
  const [broken, setBroken] = useState(false);
  const place = item.places.join(", ");
  // Their words name it best, then the place read from it, then what it is
  const name = item.title || place || (item.platform ? `${item.platform} video` : item.kind === "video" ? "Your video" : "Your photo");
  // A TikTok poster is a handle; elsewhere the name is shown as given
  const author = item.platform === "TikTok" && item.author && !/[\s@]/.test(item.author) ? `@${item.author}` : item.author;
  // The place, unless the name already says it, and who posted it
  const placeShort = place.split(",")[0].trim().toLowerCase();
  const showPlace = place && name !== place && !(placeShort && name.toLowerCase().includes(placeShort));
  const detail = [showPlace ? place : "", author].filter(Boolean).join(" · ") || (name.startsWith(item.platform) ? "" : item.platform);
  const body = (
    <>
      {broken ? (
        <span className="h-11 w-11 shrink-0 rounded-lg bg-muted" aria-hidden="true" />
      ) : (
        <img
          src={item.thumb}
          alt=""
          loading="lazy"
          onError={() => setBroken(true)}
          className="h-11 w-11 shrink-0 rounded-lg bg-muted object-cover"
        />
      )}
      <span className="min-w-0">
        <span className="block truncate text-sm text-foreground">{name}</span>
        {(detail || item.href) && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            {detail && <span className="truncate">{detail}</span>}
            {item.href && (
              <>
                {!detail && <span>Open</span>}
                <ArrowUpRight className="h-3 w-3 shrink-0" aria-hidden="true" />
              </>
            )}
          </span>
        )}
      </span>
    </>
  );
  const tile = "flex min-h-[44px] w-[16rem] max-w-[72vw] shrink-0 items-center gap-2.5 rounded-xl border border-border p-1.5 pr-3";
  return (
    <li className="shrink-0">
      {item.href ? (
        <a
          href={item.href}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${name}${detail ? `, ${detail}` : ""}, opens on ${item.platform || "its site"}`}
          title={[name, showPlace ? place : "", [item.platform, author].filter(Boolean).join(" · ")].filter(Boolean).join("\n")}
          className={cn(tile, "transition-colors hover:border-foreground focus-visible:border-foreground focus-visible:outline-none")}
        >
          {body}
        </a>
      ) : (
        <div className={tile}>{body}</div>
      )}
    </li>
  );
}
