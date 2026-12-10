import { injectPreviewMeta, previewMeta, type PreviewHeader } from "../src/lib/sharePreview";

// Serves a feedback link (/t/<token>, rewritten here by vercel.json) as the
// app's index.html with the trip's preview tags in its <head>. Link-preview
// crawlers (iMessage, WhatsApp, Slack, …) read those; people's browsers boot
// the app from the same HTML as on any other route.
//
// Anything going wrong falls back to the plain index.html: a preview without
// the trip's details beats a link that doesn't open.

// The project's public URL (also committed in .env and supabase/config.toml).
// Vercel only passes env vars to functions when set in the project settings.
const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "https://asblzlmpmyxrzbxcuiob.supabase.co";

async function fetchHeader(token: string): Promise<PreviewHeader | null> {
  if (!/^[0-9a-f]{32}$/.test(token)) return null;
  try {
    const response = await fetch(`${SUPABASE_URL}/functions/v1/trip-link`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "preview", token }),
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) return null;
    const data = await response.json();
    return data?.trip && typeof data.trip.title === "string" ? data.trip : null;
  } catch {
    return null;
  }
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const token = url.searchParams.get("token") ?? "";
  const origin = `${url.protocol}//${request.headers.get("x-forwarded-host") ?? url.host}`;

  const [shell, header] = await Promise.all([
    fetch(`${origin}/index.html`).then(r => (r.ok ? r.text() : null)).catch(() => null),
    fetchHeader(token),
  ]);
  if (!shell) return Response.redirect(`${origin}/`, 302);

  const html = injectPreviewMeta(shell, previewMeta(header, {
    pageUrl: `${origin}/t/${token}`,
    coverUrl: `${SUPABASE_URL}/functions/v1/share-cover?token=${token}`,
    fallbackImage: `${origin}/icon-512.png`,
  }));
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // Short: an organizer renaming themselves or a revoked link should show up soon.
      "Cache-Control": "public, max-age=0, s-maxage=300",
    },
  });
}
