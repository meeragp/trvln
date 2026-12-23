import { Bus, Car, Coffee, Luggage, Plane, Sandwich, TrainFront, UtensilsCrossed, type LucideIcon } from "lucide-react";
import { TripPhoto } from "@/components/TripPhoto";
import type { PlacePhoto } from "@/types/itinerary";
import { cn } from "@/lib/utils";
import type { StopRole } from "@/lib/dayView";
import { KIND_ICON } from "@/lib/kindIcons";
import { kindFamily, stopKind, type KindFamily } from "@/lib/momentKind";

const FAMILY_STYLE: Record<KindFamily, string> = {
  food: "bg-marigold/25 text-foreground",
  outdoors: "bg-success-soft text-success",
  water: "bg-primary/10 text-primary",
  culture: "bg-accent text-foreground",
};

const SIZE = "h-20 w-20 rounded-xl sm:h-24 sm:w-32";

const MEAL_ICON: Record<string, LucideIcon> = {
  Breakfast: Coffee,
  Lunch: Sandwich,
  Dinner: UtensilsCrossed,
};

// How a departure is made: the ride to the airport is not the flight.
const departureIcon = (name: string): LucideIcon =>
  /\b(bus|shuttle|coach)\b/i.test(name) ? Bus
    : /\b(train|rail|metro|subway)\b/i.test(name) ? TrainFront
    : /\b(drive|taxi|cab|uber|car|transfer)\b/i.test(name) ? Car
    : Plane;

/**
 * A stop's picture on its card: its photo, or without one, what kind of stop
 * it is, as a line icon on its family's tint. A meal is drawn by which meal it is. A checkout or a
 * flight home gets a small untinted icon, so it recedes behind the places.
 */
export function StopArt({ name, tags, role, meal, photo }: {
  name: string;
  tags?: string[];
  role: StopRole;
  meal?: string;
  photo?: PlacePhoto | null;
}) {
  if (role !== "place") {
    const Icon = role === "departure" ? departureIcon(name) : Luggage;
    return (
      <span aria-hidden="true" className="flex h-9 w-9 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        <Icon className="h-4 w-4" strokeWidth={1.5} />
      </span>
    );
  }
  const kind = meal ? "food" : stopKind({ name, tags });
  const Icon = (meal && MEAL_ICON[meal]) || KIND_ICON[kind];
  const family = kindFamily(kind);
  const icon = (
    <span
      aria-hidden="true"
      data-family={family}
      className={cn("flex items-center justify-center", SIZE, FAMILY_STYLE[family])}
    >
      <Icon className="h-7 w-7 sm:h-8 sm:w-8" strokeWidth={1.4} />
    </span>
  );
  return (
    <TripPhoto photo={photo} alt="" width={400} credit={false} className={SIZE} fallback={icon} />
  );
}
