import { Bus, Car, Footprints, Plane, Ship, TrainFront, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { DayPicture, TravelMode } from "@/types/itinerary";

const MODE_ICON: Record<TravelMode, LucideIcon> = {
  flight: Plane,
  drive: Car,
  train: TrainFront,
  bus: Bus,
  boat: Ship,
  walk: Footprints,
};

const MODE_WORD: Record<TravelMode, string> = {
  flight: "Fly",
  drive: "Drive",
  train: "Train",
  bus: "Bus",
  boat: "Boat",
  walk: "Walk",
};

const short = (place: string) => place.split(",")[0].trim();

/**
 * The picture for a day without a photo. A travel day is drawn as its
 * journey, in the loading scene's line style: an ink start, a dashed teal
 * route with the vehicle on it, and a marigold dot where the day ends. Any other day
 * without a photo shows the place it is spent in, set in the display face.
 */
export function DayArt({ travel, location, className }: {
  travel?: DayPicture["travel"];
  location: string;
  className?: string;
}) {
  if (!travel) {
    return (
      <div className={cn("flex items-center justify-center bg-accent px-3 text-center", className)}>
        <span className="font-display text-lg leading-tight text-foreground line-clamp-2">{short(location) || "Free day"}</span>
      </div>
    );
  }
  const Icon = MODE_ICON[travel.mode];
  const from = short(travel.from);
  const to = short(travel.to);
  return (
    <div
      className={cn("relative flex flex-col justify-between gap-1 bg-accent px-3 pb-2 pt-2", className)}
      role="img"
      aria-label={`${MODE_WORD[travel.mode]} from ${from} to ${to}`}
    >
      <div className="flex flex-1 items-center" aria-hidden="true">
        <span className="h-2 w-2 shrink-0 rounded-full border-[1.6px] border-foreground bg-card" />
        <span className="flex-1 border-t-[1.6px] border-dashed border-primary" />
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border bg-card">
          <Icon className="h-3.5 w-3.5 text-foreground" strokeWidth={1.8} />
        </span>
        <span className="flex-1 border-t-[1.6px] border-dashed border-primary" />
        <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-foreground bg-marigold" />
      </div>
      <div className="min-w-0 leading-tight">
        <span className="block truncate text-[10px] text-muted-foreground">from {from}</span>
        <span className="block truncate font-display text-[15px] text-foreground">{to}</span>
      </div>
    </div>
  );
}
