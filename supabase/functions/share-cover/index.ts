import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { supabaseFeedbackStore } from "../_shared/feedbackStore.ts";
import { isShareToken } from "../_shared/shareLink.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { pickPhoto } from "../_shared/placePhotos.ts";
import { linkCoverPlace } from "../_shared/shareTrip.ts";
import { loadLink } from "../_shared/tripLink.ts";

// The cover photo of a feedback link, from Google Places.
//
//   GET ?token=…          the image itself: the og:image a link preview loads
//   GET ?token=…&info=1   { imageUrl, attributions } for the invitee page, which
//                         shows the photo straight from Google with its credit
//
// Google's terms allow keeping a place id but not the photo, so nothing is
// stored: each request looks the photo up again. Previews are fetched a
// handful of times per link, so that costs cents.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const supabaseAdmin = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
);

type Attribution = { displayName: string; uri?: string };

async function lookupPhoto(placeId: string, apiKey: string, costs: CostTracker) {
  const details = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, {
    headers: { "X-Goog-Api-Key": apiKey, "X-Goog-FieldMask": "photos" },
    signal: AbortSignal.timeout(4_000),
  });
  costs.addGooglePlaces("share_cover_details", 1);
  if (!details.ok) return null;
  // The same photo of the place the trip shows: a landscape one first.
  const photo = pickPhoto((await details.json())?.photos) as { name?: unknown; authorAttributions?: unknown } | null;
  if (typeof photo?.name !== "string") return null;

  const media = await fetch(
    `https://places.googleapis.com/v1/${photo.name}/media?maxWidthPx=1200&maxHeightPx=900&skipHttpRedirect=true`,
    { headers: { "X-Goog-Api-Key": apiKey }, signal: AbortSignal.timeout(4_000) },
  );
  costs.addGooglePlaces("share_cover_photo", 1);
  if (!media.ok) return null;
  const photoUri = (await media.json())?.photoUri;
  if (typeof photoUri !== "string") return null;

  const attributions: Attribution[] = (Array.isArray(photo.authorAttributions) ? photo.authorAttributions : [])
    .filter((a: { displayName?: unknown }) => typeof a?.displayName === "string")
    .map((a: { displayName: string; uri?: unknown }) => ({ displayName: a.displayName, ...(typeof a.uri === "string" ? { uri: a.uri } : {}) }));
  return { photoUri, attributions };
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const url = new URL(req.url);
  const token = url.searchParams.get("token");
  const wantsInfo = url.searchParams.get("info") === "1";
  const notFound = () => new Response("Not found", { status: 404, headers: corsHeaders });

  const apiKey = Deno.env.get("GOOGLE_PLACES_API_KEY")?.trim();
  if (!isShareToken(token) || !apiKey) return notFound();

  const costs = new CostTracker();
  try {
    // The first option's card photo, as the organizer's app shows it, else
    // the place saved on the link when it was shared.
    const loaded = await loadLink(supabaseFeedbackStore(supabaseAdmin), token);
    if (!loaded) return notFound();
    const placeId = linkCoverPlace(loaded.link, loaded.trip.variants, loaded.options.map(o => o.variantId));
    if (!placeId) return notFound();
    const photo = await lookupPhoto(placeId, apiKey, costs);
    if (!photo) return notFound();

    if (wantsInfo) {
      return new Response(JSON.stringify({ imageUrl: photo.photoUri, attributions: photo.attributions }), {
        headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "private, max-age=600" },
      });
    }

    const image = await fetch(photo.photoUri, { signal: AbortSignal.timeout(6_000) });
    if (!image.ok || !image.body) return notFound();
    return new Response(image.body, {
      headers: {
        ...corsHeaders,
        "Content-Type": image.headers.get("Content-Type") ?? "image/jpeg",
        "Cache-Control": "public, max-age=3600",
      },
    });
  } catch (e) {
    console.error("[share-cover] failed:", e instanceof Error ? e.message : e);
    return notFound();
  } finally {
    if (costs.entries.length) void persistCost(costs, { function_name: "share-cover" });
  }
});
