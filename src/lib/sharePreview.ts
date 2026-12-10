// The meta tags a feedback link's preview is built from (iMessage, WhatsApp,
// Slack, …). Those crawlers don't run JavaScript, so the SPA can't set these:
// api/trip-preview.ts serves index.html with them swapped in, using this.
//
// Imported by the Vercel function as well as the app, so no "@/" aliases here.

export type PreviewHeader = {
  title: string;
  dates: string | null;
  organizerName: string | null;
  hasCover: boolean;
};

export type PreviewMeta = {
  title: string;
  description: string;
  url: string;
  image: string;
  largeImage: boolean;
};

const FALLBACK_TITLE = "A trip on Travellin'";

export function previewMeta(
  header: PreviewHeader | null,
  opts: { pageUrl: string; coverUrl: string; fallbackImage: string },
): PreviewMeta {
  const title = header ? (header.dates ? `${header.title} · ${header.dates}` : header.title) : FALLBACK_TITLE;
  const ask = header?.organizerName ? `${header.organizerName} wants your take.` : "Your crew wants your take.";
  return {
    title,
    description: `${ask} Tap to see the plan and weigh in. No account needed.`,
    url: opts.pageUrl,
    image: header?.hasCover ? opts.coverUrl : opts.fallbackImage,
    largeImage: !!header?.hasCover,
  };
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** index.html with its title, description, Open Graph and Twitter tags replaced, and kept out of search. */
export function injectPreviewMeta(html: string, meta: PreviewMeta): string {
  const t = escapeHtml(meta.title);
  const d = escapeHtml(meta.description);
  const img = escapeHtml(meta.image);
  const tags = [
    `<title>${t}</title>`,
    `<meta name="description" content="${d}" />`,
    `<meta name="robots" content="noindex, nofollow" />`,
    `<meta property="og:site_name" content="Travellin'" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${t}" />`,
    `<meta property="og:description" content="${d}" />`,
    `<meta property="og:url" content="${escapeHtml(meta.url)}" />`,
    `<meta property="og:image" content="${img}" />`,
    `<meta name="twitter:card" content="${meta.largeImage ? "summary_large_image" : "summary"}" />`,
    `<meta name="twitter:title" content="${t}" />`,
    `<meta name="twitter:description" content="${d}" />`,
    `<meta name="twitter:image" content="${img}" />`,
  ].join("\n    ");
  const stripped = html
    .replace(/<title>[\s\S]*?<\/title>\s*/i, "")
    .replace(/<meta\s+(?:property|name)="(?:og:[^"]*|twitter:[^"]*|description|robots)"[^>]*>\s*/gi, "");
  return stripped.replace(/<\/head>/i, `    ${tags}\n  </head>`);
}
