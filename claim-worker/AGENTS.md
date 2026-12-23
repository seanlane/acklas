# AGENTS.md (claim-worker)

> **Architecture:** Worker → Queue → API. Queue payload schema is a cross-service contract
> with `api/` — never change it unilaterally. Scoring/ingest `MUST` rules live in `api/AGENTS.md`.

Scope: Cloudflare Worker that receives claims, validates/rate-limits them, batches submissions, and sends batches to a Cloudflare Queue.

## Start here

- Main worker code: `src/index.ts`
- Claim formats registry + path parse: `src/formats/` (`parseClaimPathSegment`, `FORMAT_REGISTRY`)
- Name charset: `src/validName.ts`
- Slur gate: `src/nameBlocklist.ts` (generated from profanease `Category.SLUR`)
- Shared types: `src/types.ts`
- Runtime config: `wrangler.toml` / `wrangler.example.toml`

## Local run

Install and run:

```bash
npm install
npm run dev   # wrangler dev --env dev → http://localhost:8787
```

Format preview page (scratch):

```bash
# terminal A
cd claim-worker && npm run dev
# terminal B
python3 -m http.server 8765 --directory scratch
# open http://localhost:8765/claim-formats-preview.html — host chip "local"
```

Useful scripts:

- `npm run gen-slur-terms` (also runs on postinstall / pretest / predev / deploy)
- `npm run test`
- `npm run types`
- `npm run dev-deploy`
- `npm run prod-deploy`

Local dev note: `wrangler dev --env dev` simulates the queue **producer binding** locally (Miniflare), so
`QUEUE.send` paths are testable without deploying. The `api/` side pulls via the Cloudflare REST
API, which Miniflare does not expose — end-to-end queue flow is verified in staging.

## Fast verification

- Type/runtime sanity: `npm run dev` starts cleanly.
- Tests: `npm run test` (or `make test-worker` from repo root — same as CI).
- Manual claim request (example): `GET /claim?name=tester`.

If changing rate limit behavior, validate both name+IP and IP-only limiter paths.

Local dry preview: on `ENVIRONMENT=dev` **and** a loopback target (`localhost` / `127.0.0.1` / `::1` host or loopback IP), `?dry=1` (or `?preview=1`) skips rate limiters and Queue enqueue, still returns full format bodies with `X-Acklas-Preview: dry`. ICS uses `text/plain` under dry so browsers do not download. Deployed `dev.acklas.com` ignores `dry=1`.

## Implementation notes

- Accepted claim entrypoints: legacy `/claim?name=` + `/claim.gif`, path `/claim/<name>[.<ext>]`, `/claim/<name>/health`, live `/claim/<name>/badge.svg` (GET/HEAD/POST; OPTIONS does not claim), plus `/claim/<name>/oembed` (GET/HEAD; **no** claim enqueue). `/claim/<name>/card.png` is retired and 302s to the static `og-v2.jpg` (no claim). `FORMAT_REGISTRY` keys: `txt` `html` `json` `gif` `png` `svg` `ics` `rss` `xml` `atom` `opml` `jpg` `jpeg` `webp` `avif` `heic` `ico` `bmp` `tif` `tiff` `wav` `mp3` `mp4` `woff2` `wasm` `doc` `xls` `ppt` `md` `csv` `tsv` `yaml` `yml` `toml` `jsonl` `ndjson` `rtf` `vcf` `css` `js` `sh` `bat` `ps1` `srt` `vtt` `webmanifest` `kml` `geojson` `gpx` `pdf` `docx` `xlsx` `pptx`. Image/audio/font/legacy-Office bodies are static beacons; text/geo/OOXML/PDF are generated from the claim row; `.kml`/`.geojson`/`.gpx` include Cloudflare `cf.latitude`/`cf.longitude` when present. Last `.ext` peels only when registered; unknown suffix stays in the name → invalid-name. Bare `/claim/<name>` (no ext): **HTML** when `Accept` includes `text/html`, else **txt** (never empty 204).
- Live badge (`src/formats/badge.ts` + `svgType.ts`): identity SVG — faction mark fills the left cell (hatch + kit stroke border), name on the kit stroke fill, Jost wordmark, 0.5px ink frame. Kit colors from `src/kitColor.ts`. Name is IBM Plex Sans Condensed. Text is outlined to paths (latin-subset OFL fonts in `fontBytes.ts`) so GitHub camo does not need webfonts. No snapshot stats. Memo SVG per name (~15s). Still enqueues a claim; response always **200** + `no-store` + `X-Acklas-Claim`. **Must not** call the Dallas scorer.
- HTML receipt (`src/formats/htmlReceipt.ts`): flight-strip plate — faction mark fills its cell, from/colo, masked IP. Time stays on the status line. Mobile stacks facts under the name. Never originalIp.
- Scheduled formats (`src/formats/ics.ts` / `rss.ts` / `atom.ts` / `scheduled.ts`): `/claim/<name>/health` → `text/plain` `ok`; `.ics` VCALENDAR of flips involving name (stable `UID=flip-{id}-{time_ms}@acklas.com`, `REFRESH-INTERVAL PT1H`); `.rss`/`.xml` RSS of last ~50 flips (`GUID=flip-{id}-{time_ms}`); `.atom` Atom 1.0 and `.opml` OPML 2.0 of the same flips. Bodies from CDN snapshot only via `flipsForName` — **never** Dallas API/admin.

- Claim response headers always include `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `X-Acklas-Claim: ok|limited|invalid-name|error`. Fetcher embeds set `Access-Control-Allow-Origin: *`; **JSON does not** (itty `corsify` allowlist only — blocks third-party browser reads of visitor IP/geo). Allowlist includes `acklas.com` and `dev.acklas.com`.
- Public-host helpers live in `src/publicHosts.ts` (`feOrigin` / `publicClaimHost` / OG URLs). Product chrome and claim copy say `acklas`. ICS UIDs use `@acklas.com`.
- Public JSON body is a **subset**: `name`, `colo`, `country`, `region`, `time_ms`, `recordedIp` (+ `error`). Never `originalIp` / city / postal / ASN (`publicClaimJson`).
- Status policy: FE JSON (`/claim?name=` + `Accept: application/json`, and path `.json`) keeps real **400/429/5xx**. Fetcher formats (gif/png/svg/txt/html + Accept image/* + badge.svg) always **200** with outcome in `X-Acklas-Claim` so `<img>`/monitors do not back off.
- Repeat-skip (`src/repeatSkip.ts`): Cache API key = `recordedIp`, value = last accepted name, TTL **300s**. Hit when the stored name equals this claim → success body for the requested format, **no** enqueue. Miss (new IP or name change) → enqueue then `cache.put` the new name. Steal-back (`sean` → `sean2` → `sean`) enqueues. Complements Workers Rate Limiting bindings (name+IP / IP-only); for edge rules, Cloudflare dashboard → WAF/Rate limiting on `w.acklas.com/claim*` (and apex `/claim*` when routed) is recommended as a coarse abuse backstop — bindings remain authoritative for product limits.
- Attribution extras on `ClaimSubmission` (ignored by Go `claims.Claim` JSON today): `via` (format key), `ua_class` (`src/uaClass.ts`), optional `src` query (≤32), `referer_origin` (origin only). For history dual-send / analytics — **not** scored; no SQLite migration in the formats epic yet.

- Name validation is in `src/validName.ts` (`validName` / `NAME_CHAR_PATTERN`); max length from `NAME_MAX_LEN` (40). Charset: alnum + `@ : + - _` — **no** `.` (avoids path-suffix name forks; registered `.ext` is peeled before validate) and **no** `/ ^ ! *` (path + shells). Legacy scored names with removed chars may still display; new claims reject them.
- Slur / hate terms are a separate gate in `src/nameBlocklist.ts`. `scripts/gen-slur-terms.mts` reads English `Category.SLUR` from the `profanease` package (`profanease/langs/en`) and writes gitignored `src/slurTerms.generated.ts` with already-normalized terms. Do not vendor, commit, or hand-edit that list, and do not call `Profanease.check()` (that matcher misses concatenated names). Matching normalizes the claim name (leet, drop separators) and rejects on the same `invalid-name` path as a bad charset. Existing scored names stay until `POST /admin/delete-name`.
- Batching (Option 2, best-effort per warm isolate): append plain `ClaimSubmission` values under a mutex; the invocation that creates the shared scheduler passes it once to its own `ctx.waitUntil`. Later requests may append / threshold-wake but must not `waitUntil` a foreign promise or retain `Request`/`Response`/`ExecutionContext`. Coalesce window ≤2s; flush via `QUEUE.send(batchEnvelope)` only (never `QUEUE.sendBatch` — that writes independent messages). Split before ≤100 claims or <128 KiB UTF-8 serialized envelope. Not durable across isolate eviction; terminal send failure emits structured telemetry then drops volatile claims.
- Queue payload format emitted by worker must stay compatible with API parser.
- Live dock notify is best-effort after HTTP accept: `ctx.waitUntil` → cross-script `FEED_HUB.getByName("global").appendClaim` with a masked recents row (`src/maskIp.ts`). Repeat-skip / limited / invalid / dry-preview skip notify. Notify failure is swallowed; claim TTFB does not wait on the hub. Scoring queue payload is unchanged. Bindings: `wrangler.example.toml` `FEED_HUB` → `feed-staging` / `feed-prod`.
- **Only ISO 3166-1 countries reach the queue.** Cloudflare's `cf.country` also carries `XX` (no country data) and `T1` (Tor exit node); `isoCountry` nulls both, which also suppresses the composed `region` so no `T1-*` pseudo-region is minted. The claim is still accepted and still scores its colo, and the raw `CF-IPCountry` stays in the claim's `headerCountry` as the audit trail. Dropping them here rather than at scoring time keeps the engine's rule that every non-NULL country is a territory, so nothing downstream needs a deny list. Any new pseudo-code Cloudflare introduces belongs in `PSEUDO_COUNTRIES`, not in a frontend special case.

## Guardrails

- Preserve abuse protections (rate limiting + validation) unless explicitly changing policy.
- Avoid changing queue payload schema without synchronized API updates.
- Keep CORS rules explicit and minimal.

## Done criteria

- Worker runs locally and changed route behavior is manually exercised.
- Tests pass or failures are explained.
- Queue payload/schema changes are documented and coordinated with `api/`.
