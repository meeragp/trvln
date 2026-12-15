import type { IncomingMessage, ServerResponse } from "node:http";

// The link preview of a feedback link (/t/<token>) for chat apps' crawlers:
// iMessage, WhatsApp, Slack, Discord, Telegram, … They don't run JavaScript,
// so the SPA can't give them the trip's title and photo. vercel.json sends
// only their requests here (matched on user agent); people get the app
// directly, so this function can never stand between a person and the trip.
//
// Self-contained on purpose: package.json makes this an ES module, and Node's
// ES modules can't resolve extensionless relative imports. The helpers are
// exported for src/lib/tripPreview.test.ts.

// The project's public URL (also committed in .env and supabase/config.toml).
// Vercel only passes env vars to functions when set in the project settings.
const SUPABASE_URL =
  process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "https://asblzlmpmyxrzbxcuiob.supabase.co";

export type PreviewHeader = {
  title: string;
  dates: string | null;
  organizerName: string | null;
  hasCover: boolean;
  /** A whole-trip link: how many options it carries. */
  optionCount?: number;
};

export type PreviewMeta = {
  title: string;
  description: string;
  url: string;
  image: string;
  largeImage: boolean;
};

export function previewMeta(
  header: PreviewHeader | null,
  opts: { pageUrl: string; coverUrl: string; fallbackImage: string },
): PreviewMeta {
  const title = header ? (header.dates ? `${header.title} · ${header.dates}` : header.title) : "A trip on Travellin'";
  const who = header?.organizerName ?? "Your crew";
  const options = header?.optionCount && header.optionCount > 1 ? header.optionCount : 0;
  const description = options
    ? `${who} wants your take on ${options} ways to do it. Tap to compare them and pick a favorite. No account needed.`
    : `${who} wants your take. Tap to see the plan and weigh in. No account needed.`;
  return {
    title,
    description,
    url: opts.pageUrl,
    image: header?.hasCover ? opts.coverUrl : opts.fallbackImage,
    largeImage: !!header?.hasCover,
  };
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** A small page that is all head: what a crawler reads, plus a link a person could follow. */
export function previewHtml(meta: PreviewMeta, appUrl: string): string {
  const t = escapeHtml(meta.title);
  const d = escapeHtml(meta.description);
  const img = escapeHtml(meta.image);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${t}</title>
    <meta name="description" content="${d}" />
    <meta name="robots" content="noindex, nofollow" />
    <meta property="og:site_name" content="Travellin'" />
    <meta property="og:type" content="website" />
    <meta property="og:title" content="${t}" />
    <meta property="og:description" content="${d}" />
    <meta property="og:url" content="${escapeHtml(meta.url)}" />
    <meta property="og:image" content="${img}" />
    <meta name="twitter:card" content="${meta.largeImage ? "summary_large_image" : "summary"}" />
    <meta name="twitter:title" content="${t}" />
    <meta name="twitter:description" content="${d}" />
    <meta name="twitter:image" content="${img}" />
  </head>
  <body>
    <h1>${t}</h1>
    <p>${d}</p>
    <p><a href="${escapeHtml(appUrl)}">Open the trip</a></p>
  </body>
</html>
`;
}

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

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Whatever goes wrong, answer with a page: a generic preview beats an error.
  let html: string;
  let origin = "https://trvln.vercel.app";
  let token = "";
  try {
    const host = first(req.headers["x-forwarded-host"]) ?? first(req.headers.host) ?? "";
    const proto = first(req.headers["x-forwarded-proto"]) ?? "https";
    if (host) origin = `${proto}://${host}`;
    token = new URL(req.url ?? "/", origin).searchParams.get("token") ?? "";
    const header = await fetchHeader(token);
    const pageUrl = `${origin}/t/${token}`;
    html = previewHtml(previewMeta(header, {
      pageUrl,
      coverUrl: `${SUPABASE_URL}/functions/v1/share-cover?token=${token}`,
      fallbackImage: `${origin}/icon-512.png`,
    }), `${pageUrl}?app=1`);
  } catch {
    html = previewHtml(previewMeta(null, {
      pageUrl: `${origin}/t/${token}`, coverUrl: "", fallbackImage: `${origin}/icon-512.png`,
    }), `${origin}/`);
  }
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  // Short: an organizer renaming themselves or a revoked link should show up soon.
  res.setHeader("Cache-Control", "public, max-age=0, s-maxage=300");
  res.end(html);
}
