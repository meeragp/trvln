import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { photoSrc } from "@/lib/tripPictures";
import type { PlacePhoto } from "@/types/itinerary";

interface TripPhotoProps {
  photo: PlacePhoto | null | undefined;
  alt: string;
  width?: 400 | 800 | 1200;
  className?: string;
  // Shown when there is no photo, or it fails to load.
  fallback: ReactNode;
  // The photographer's credit, which Google asks to be shown with the photo.
  // Small tiles leave it to their title attribute.
  credit?: boolean;
}

/** A Google Places photo, credited to its authors, or the fallback. Sized by
 *  className; the image covers it. */
export function TripPhoto({ photo, alt, width = 800, className, fallback, credit = true }: TripPhotoProps) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!photo || failed === photo.name) return <>{fallback}</>;
  const authors = photo.attributions.map(a => a.displayName).join(", ");
  const first = photo.attributions[0];
  return (
    <div className={cn("relative overflow-hidden bg-muted", className)}>
      <img
        src={photoSrc(photo, width)}
        alt={alt}
        title={authors ? `Photo: ${authors}` : undefined}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(photo.name)}
        className="absolute inset-0 h-full w-full object-cover"
      />
      {credit && first && (
        <span className="absolute bottom-1.5 left-1.5 z-20 max-w-[85%] truncate rounded bg-foreground/70 px-1.5 py-0.5 text-[10px] leading-tight text-background">
          {first.uri ? (
            <a href={first.uri} target="_blank" rel="noopener noreferrer" className="hover:underline">
              {authors}
            </a>
          ) : authors}
        </span>
      )}
    </div>
  );
}
