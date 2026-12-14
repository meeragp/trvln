import {
  Bike, Binoculars, Compass, Footprints, Landmark, Mountain, MountainSnow, Music, PartyPopper,
  Sailboat, ShoppingBag, Sunrise, Sunset, Telescope, Tent, TreePine, UtensilsCrossed, Waves,
  Palmtree, Wine, type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { momentKind, titlePlace, type MomentKind } from "@/lib/momentKind";

const KIND_ICON: Record<MomentKind, LucideIcon> = {
  celebration: PartyPopper,
  stars: Telescope,
  sunrise: Sunrise,
  sunset: Sunset,
  glacier: MountainSnow,
  "hot-springs": Waves,
  wildlife: Binoculars,
  wine: Wine,
  food: UtensilsCrossed,
  boat: Sailboat,
  beach: Palmtree,
  music: Music,
  market: ShoppingBag,
  culture: Landmark,
  bike: Bike,
  camp: Tent,
  forest: TreePine,
  mountain: Mountain,
  walk: Footprints,
  explore: Compass,
};

const SIZES = {
  // A moment tile: the drawing, and the place under it in the display face.
  lg: { ring: "h-[72px] w-[72px]", icon: "h-8 w-8", place: "text-xl", pattern: true },
  // A day in the day strip.
  md: { ring: "h-9 w-9", icon: "h-4 w-4", place: "text-[13px]", pattern: false },
  // A thumbnail beside a title, which says the rest.
  sm: { ring: "h-9 w-9", icon: "h-4 w-4", place: null, pattern: false },
} as const;

/**
 * The picture for a moment or day without a photo: what it is, drawn as a
 * line icon on a card disc with a marigold mark, and where, set in the
 * display face. A large tile is papered with the same icon, faintly, so it
 * reads as a picture rather than an empty box.
 */
export function MomentArt({ title, place, size = "lg", className }: {
  title: string;
  // Where it happens; taken from the title ("…, Puerto Natales") when not given.
  place?: string | null;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const Icon = KIND_ICON[momentKind(title)];
  const s = SIZES[size];
  const where = s.place ? (place ?? titlePlace(title))?.split(",")[0].trim() : null;
  return (
    <div
      aria-hidden="true"
      className={cn("relative flex flex-col items-center justify-center gap-2 overflow-hidden bg-accent px-3 text-center", className)}
    >
      {s.pattern && (
        <span className="absolute inset-0 flex flex-col justify-center gap-5 text-primary/[0.13]">
          {Array.from({ length: 6 }, (_, row) => (
            <span key={row} className={cn("flex shrink-0 justify-center gap-7", row % 2 === 1 && "translate-x-[30px]")}>
              {Array.from({ length: 14 }, (_, col) => <Icon key={col} className="h-8 w-8 shrink-0" strokeWidth={1.25} />)}
            </span>
          ))}
        </span>
      )}
      <span className={cn("relative flex shrink-0 items-center justify-center rounded-full border border-border bg-card shadow-[0_0_0_10px_hsl(var(--accent))]", s.pattern ? "" : "shadow-none", s.ring)}>
        <Icon className={cn("text-primary", s.icon)} strokeWidth={1.5} />
        <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border border-foreground bg-marigold" />
      </span>
      {where && (
        <span className={cn("relative max-w-full truncate rounded bg-accent px-2 font-display leading-tight text-foreground", s.place)}>{where}</span>
      )}
    </div>
  );
}
