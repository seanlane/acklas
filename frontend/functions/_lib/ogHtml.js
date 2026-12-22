/** Escape text before interpolating into HTML attribute/text nodes. */
export function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Conservative crawler / preview User-Agents that need server-side OG tags. */
export const OG_BOT_UA =
  /facebookexternalhit|Facebot|Twitterbot|LinkedInBot|Slackbot|Slack-ImgProxy|Discordbot|WhatsApp|TelegramBot|SkypeUriPreview|Applebot|Googlebot|bingbot|DuckDuckBot|Baiduspider|Embedly|Quora Link Preview|redditbot|Pinterest|vkShare|W3C_Validator|Iframely/i;

export function isOgBot(userAgent) {
  return OG_BOT_UA.test(String(userAgent || ''));
}

/**
 * Upsert a meta tag in an HTML document string.
 * @param {string} html
 * @param {'name'|'property'} attr
 * @param {string} key
 * @param {string} content
 */
export function upsertMeta(html, attr, key, content) {
  const safe = escapeHtml(content);
  const re = new RegExp(
    `<meta\\s+[^>]*${attr}=["']${key}["'][^>]*>`,
    'i',
  );
  const tag = `<meta ${attr}="${key}" content="${safe}" />`;
  if (re.test(html)) {
    return html.replace(re, tag);
  }
  return html.replace(/<\/head>/i, `  ${tag}\n</head>`);
}

/**
 * Apply share-card title/description/url/image to a built index.html.
 * @param {string} html
 * @param {{ title: string, description: string, url: string, image: string }} og
 */
export function applyOgTags(html, og) {
  let out = html;
  out = out.replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtml(og.title)}</title>`);
  out = upsertMeta(out, 'name', 'description', og.description);
  out = upsertMeta(out, 'property', 'og:title', og.title);
  out = upsertMeta(out, 'property', 'og:description', og.description);
  out = upsertMeta(out, 'property', 'og:url', og.url);
  out = upsertMeta(out, 'property', 'og:image', og.image);
  out = upsertMeta(out, 'name', 'twitter:image', og.image);
  out = upsertMeta(out, 'name', 'twitter:card', 'summary_large_image');
  return out;
}

/**
 * Claim-worker origin for a Pages host (apex `/claim*` shares the worker with w.*).
 * @param {string} origin
 */
export function claimWorkerOrigin(origin) {
  try {
    const host = new URL(origin).hostname;
    if (host === 'acklas.com' || host === 'www.acklas.com') return 'https://acklas.com';
    if (host === 'dev.acklas.com') return 'https://dev.acklas.com';
  } catch {
    /* fall through */
  }
  return String(origin || '').replace(/\/+$/, '') || 'https://acklas.com';
}

export function factionOg(origin, name) {
  const n = String(name || '').trim().slice(0, 40);
  const title = n ? `${n} · ACKLas` : 'Faction · ACKLas';
  const description = n
    ? `${n} on acklas — holdings across countries, regions, and colos.`
    : 'A territory game played with internet routing.';
  const url = n
    ? `${origin}/faction?name=${encodeURIComponent(n)}`
    : `${origin}/faction`;
  const image = `${origin}/og-v2.jpg`;
  return {
    title,
    description,
    url,
    image,
  };
}

export function territoryOg(origin, id) {
  const code = String(id || '').trim().slice(0, 32);
  const title = code ? `${code} · ACKLas` : 'Territory · ACKLas';
  const description = code
    ? `${code} on acklas — who holds this territory right now.`
    : 'A territory game played with internet routing.';
  const url = code
    ? `${origin}/territory?id=${encodeURIComponent(code)}`
    : `${origin}/territory`;
  return {
    title,
    description,
    url,
    image: `${origin}/og-v2.jpg`,
  };
}
