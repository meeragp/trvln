import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { PHOTO_NAME, pickPhoto, samePhoto } from "../_shared/placePhotos.ts";

// Serves one Google Places photo for an <img> tag: GET
//   /place-photo?name=places/{placeId}/photos/{photoId}&w=800
// answers with a redirect to the image. The API key stays here; the trip only
// stores the photo's resource name (see _shared/placePhotos.ts).
//
// Google's photo names can expire. When one has, the place's current photos
// are fetched by its id and the same one is served, found by its size and
// author (&pw, &ph, &by); if it is gone, the first landscape one is. So a trip
// saved months ago still shows its picture.
//
// Only Places photo names are accepted, and only a few widths, so this cannot
// be pointed at anything else.

const WIDTHS = [400, 800, 1200];

const corsHeaders = { "Access-Control-Allow-Origin": "*" };

const notFound = () =>
  new Response("Not found", { status: 404, headers: { ...corsHeaders, "Cache-Control": "public, max-age=300" } });

async function photoUri(name: string, width: number, apiKey: string): Promise<string | null> {
  const response = await fetch(
    `https://places.googleapis.com/v1/${name}/media?maxWidthPx=${width}&skipHttpRedirect=true`,
    { headers: { "X-Goog-Api-Key": apiKey }, signal: AbortSignal.timeout(6_000) },
  );
  if (!response.ok) {
    console.warn(`[place-photo] ${response.status} for ${name.slice(0, 80)}`);
    return null;
  }
  const data = await response.json().catch(() => null);
  const uri = data?.photoUri;
  return typeof uri === "string" && /^https:\/\//.test(uri) ? uri : null;
}

async function currentPhotoName(placeId: string, apiKey: string, was: { width: number; height: number; by: string }): Promise<string | null> {
  const response = await fetch(`https://places.googleapis.com/v1/places/${placeId}`, {
    headers: { "X-Goog-Api-Key": apiKey, "X-Goog-FieldMask": "photos" },
    signal: AbortSignal.timeout(6_000),
  });
  if (!response.ok) return null;
  const data = await response.json().catch(() => null);
  const photo = samePhoto(data?.photos, was) ?? pickPhoto(data?.photos);
  return photo && PHOTO_NAME.test(photo.name as string) ? photo.name as string : null;
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405, headers: corsHeaders });

  const url = new URL(req.url);
  const name = url.searchParams.get("name") ?? "";
  if (!PHOTO_NAME.test(name)) return notFound();
  const asked = Number(url.searchParams.get("w")) || 800;
  const width = WIDTHS.find(w => w >= asked) ?? WIDTHS[WIDTHS.length - 1];

  const apiKey = Deno.env.get("GOOGLE_PLACES_API_KEY")?.trim();
  if (!apiKey) return notFound();

  const costs = new CostTracker();
  let photos = 0;
  try {
    photos++;
    let uri = await photoUri(name, width, apiKey);
    if (!uri) {
      // The name may have expired: ask the place for its photos now.
      const placeId = name.split("/")[1];
      const fresh = await currentPhotoName(placeId, apiKey, {
        width: Number(url.searchParams.get("pw")) || 0,
        height: Number(url.searchParams.get("ph")) || 0,
        by: url.searchParams.get("by") ?? "",
      });
      if (fresh && fresh !== name) {
        photos++;
        uri = await photoUri(fresh, width, apiKey);
      }
    }
    if (!uri) return notFound();
    return new Response(null, {
      status: 302,
      // Google's photo address is short-lived, so the redirect is cached for
      // an hour; the image it points at is cached by the browser on its own.
      headers: { ...corsHeaders, Location: uri, "Cache-Control": "public, max-age=3600" },
    });
  } catch (error) {
    console.error("[place-photo] failed:", error instanceof Error ? error.message : error);
    return notFound();
  } finally {
    costs.addGooglePlacePhotos("place_photo", photos);
    void persistCost(costs, { function_name: "place-photo" });
  }
});
