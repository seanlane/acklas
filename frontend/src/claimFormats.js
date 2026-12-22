/**
 * Claim response format extensions (mirrors claim-worker FORMAT_REGISTRY keys).
 * Keep in sync when the worker registry gains/drops an ext.
 */
export const CLAIM_FORMAT_EXTS = Object.freeze([
  'gif',
  'png',
  'svg',
  'txt',
  'html',
  'json',
  'ics',
  'rss',
  'xml',
  'atom',
  'opml',
  'jpg',
  'jpeg',
  'webp',
  'avif',
  'heic',
  'ico',
  'bmp',
  'tif',
  'tiff',
  'wav',
  'mp3',
  'mp4',
  'woff2',
  'wasm',
  'doc',
  'xls',
  'ppt',
  'md',
  'csv',
  'tsv',
  'yaml',
  'yml',
  'toml',
  'jsonl',
  'ndjson',
  'rtf',
  'vcf',
  'css',
  'js',
  'sh',
  'bat',
  'ps1',
  'srt',
  'vtt',
  'webmanifest',
  'kml',
  'geojson',
  'gpx',
  'pdf',
  'docx',
  'xlsx',
  'pptx',
]);

/**
 * Input / docs placeholder. Outside validName charset (`<>` / spaces / dots banned),
 * so it cannot be submitted by accident; leave unencoded in path examples.
 */
export const CLAIM_NAME_PLACEHOLDER = '<your name here>';

/** Path segment for docs: placeholder stays literal; real names are encoded. */
function pathNameSegment(name) {
  const raw = String(name ?? '').trim() || CLAIM_NAME_PLACEHOLDER;
  if (raw === CLAIM_NAME_PLACEHOLDER) return CLAIM_NAME_PLACEHOLDER;
  return encodeURIComponent(raw);
}

/**
 * Path-form claim URL: `/claim/<name>` or `/claim/<name>.<ext>`.
 * @param {string} host claim-worker origin (no trailing slash)
 * @param {string} [name]
 * @param {string} [ext] registered format; omit for empty Accept / default body
 */
export function claimPathUrl(host, name = CLAIM_NAME_PLACEHOLDER, ext = '') {
  const base = String(host || '').replace(/\/+$/, '');
  const n = pathNameSegment(name);
  const e = String(ext || '')
    .trim()
    .toLowerCase()
    .replace(/^\./, '');
  if (e && CLAIM_FORMAT_EXTS.includes(e)) {
    return `${base}/claim/${n}.${e}`;
  }
  return `${base}/claim/${n}`;
}

/**
 * Legacy query-form (still accepted): `/claim?name=` and `/claim.gif?name=`.
 * @param {string} host
 * @param {string} [name]
 * @param {'claim'|'gif'} [kind]
 */
export function claimQueryUrl(host, name = CLAIM_NAME_PLACEHOLDER, kind = 'claim') {
  const base = String(host || '').replace(/\/+$/, '');
  const n = pathNameSegment(name);
  if (kind === 'gif') return `${base}/claim.gif?name=${n}`;
  return `${base}/claim?name=${n}`;
}
