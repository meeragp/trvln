import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { supabaseFeedbackStore } from "../_shared/feedbackStore.ts";
import { hashDeviceToken, isDeviceToken } from "../_shared/shareLink.ts";
import { handleTripLink } from "../_shared/tripLink.ts";

// The invitee's side of a feedback link: open it, enter a first name, and (from
// M2) give feedback. No account: the invitee is the device token their browser
// sends in x-device-token, stored only as a hash. All logic, and every privacy
// rule, is in _shared/tripLink.ts.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-device-token",
};

const supabaseAdmin = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
);

const Token = z.string().regex(/^[0-9a-f]{32}$/);

const RequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("view"), token: Token, version: z.number().int().min(1).max(10_000).optional() }),
  z.object({ action: z.literal("join"), token: Token, name: z.string().max(200) }),
  z.object({ action: z.literal("preview"), token: Token }),
]);

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });

  try {
    const parsed = RequestSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return json(400, { error: "invalid_input" });
    const device = req.headers.get("x-device-token");
    const deviceHash = isDeviceToken(device) ? await hashDeviceToken(device) : null;
    const result = await handleTripLink({ store: supabaseFeedbackStore(supabaseAdmin) }, deviceHash, parsed.data);
    return json(result.status, result.body);
  } catch (e) {
    console.error("[trip-link] failed:", e instanceof Error ? e.message : e);
    return json(500, { error: "server_error" });
  }
});
