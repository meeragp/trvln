import {
  Bike, Binoculars, Compass, Footprints, Landmark, Mountain, MountainSnow, Music, PartyPopper,
  Sailboat, ShoppingBag, Sunrise, Sunset, Telescope, Tent, TreePine, UtensilsCrossed, Waves,
  Palmtree, Wine, type LucideIcon,
} from "lucide-react";
import type { MomentKind } from "@/lib/momentKind";

/** The line icon each kind of moment, day or stop is drawn with. */
export const KIND_ICON: Record<MomentKind, LucideIcon> = {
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
