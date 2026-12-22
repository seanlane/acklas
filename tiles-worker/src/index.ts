/**
 * ZXY + TileJSON for PMTiles archives in R2.
 *
 * Vendored from protomaps/PMTiles serverless/cloudflare (pmtiles 4.x) so this
 * repo does not depend on that monorepo's relative imports. URL shape:
 *   /{name}.json          TileJSON
 *   /{name}/{z}/{x}/{y}.mvt
 * R2 key is `{name}.pmtiles` unless PMTILES_PATH overrides it.
 */
import {
  Compression,
  EtagMismatch,
  PMTiles,
  type RangeResponse,
  ResolvedValueCache,
  type Source,
  TileType,
  tileTypeExt,
} from "pmtiles";
import { fontPath, pmtilesPath, tilePath } from "./path";

interface Env {
  ALLOWED_ORIGINS?: string;
  BUCKET: R2Bucket;
  CACHE_CONTROL?: string;
  PMTILES_PATH?: string;
  PUBLIC_HOSTNAME?: string;
}

class KeyNotFoundError extends Error {}

async function nativeDecompress(
  buf: ArrayBuffer,
  compression: Compression,
): Promise<ArrayBuffer> {
  if (compression === Compression.None || compression === Compression.Unknown) {
    return buf;
  }
  if (compression === Compression.Gzip) {
    const stream = new Response(buf).body;
    const result = stream?.pipeThrough(new DecompressionStream("gzip"));
    return new Response(result).arrayBuffer();
  }
  throw new Error("Compression method not supported");
}

const CACHE = new ResolvedValueCache(25, undefined, nativeDecompress);

class R2Source implements Source {
  env: Env;
  archiveName: string;

  constructor(env: Env, archiveName: string) {
    this.env = env;
    this.archiveName = archiveName;
  }

  getKey() {
    return this.archiveName;
  }

  async getBytes(
    offset: number,
    length: number,
    _signal?: AbortSignal,
    etag?: string,
  ): Promise<RangeResponse> {
    const resp = await this.env.BUCKET.get(
      pmtilesPath(this.archiveName, this.env.PMTILES_PATH),
      {
        range: { offset, length },
        onlyIf: { etagMatches: etag },
      },
    );
    if (!resp) throw new KeyNotFoundError("Archive not found");

    const object = resp as R2ObjectBody;
    if (!object.body) throw new EtagMismatch();

    return {
      data: await object.arrayBuffer(),
      etag: object.etag,
      cacheControl: object.httpMetadata?.cacheControl,
      expires: object.httpMetadata?.cacheExpiry?.toISOString(),
    };
  }
}

function allowedOrigin(env: Env, request: Request): string {
  if (!env.ALLOWED_ORIGINS) return "";
  const origin = request.headers.get("Origin");
  for (const candidate of env.ALLOWED_ORIGINS.split(",")) {
    const trimmed = candidate.trim();
    if (trimmed === origin || trimmed === "*") return trimmed;
  }
  return "";
}

/**
 * Public tile/font CDN: always emit ACAO. Prefer an allowlisted Origin (or `*`),
 * otherwise fall back to `*` so Pages preview hosts and new FE origins still load glyphs.
 */
function corsAllowOrigin(env: Env, request: Request): string {
  return allowedOrigin(env, request) || "*";
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const method = request.method.toUpperCase();
    if (method === "POST") {
      return new Response(undefined, { status: 405 });
    }

    const url = new URL(request.url);
    const origin = corsAllowOrigin(env, request);

    // MapLibre glyph PBFs: /fonts/{fontstack}/{range}.pbf → R2 fonts/…
    const font = fontPath(url.pathname);
    if (font.ok) {
      if (method === "OPTIONS") {
        const h = new Headers({
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          Vary: "Origin",
        });
        return new Response(null, { status: 204, headers: h });
      }
      const cache = caches.default;
      const cached = await cache.match(request.url);
      if (cached) {
        const headers = new Headers(cached.headers);
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Vary", "Origin");
        return new Response(cached.body, { headers, status: cached.status });
      }
      const obj = await env.BUCKET.get(font.r2Key);
      if (!obj) {
        return new Response("Font range not found", { status: 404 });
      }
      const headers = new Headers({
        "Content-Type": "application/x-protobuf",
        "Cache-Control": env.CACHE_CONTROL || "public, max-age=86400",
      });
      const body = await obj.arrayBuffer();
      const cacheable = new Response(body, { headers, status: 200 });
      ctx.waitUntil(cache.put(request.url, cacheable.clone()));
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Vary", "Origin");
      return new Response(body, { headers, status: 200 });
    }

    const parsed = tilePath(url.pathname);
    if (!parsed.ok) return new Response("Invalid URL", { status: 404 });

    if (method === "OPTIONS") {
      const h = new Headers({
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        Vary: "Origin",
      });
      return new Response(null, { status: 204, headers: h });
    }

    const cache = caches.default;
    const cached = await cache.match(request.url);
    if (cached) {
      const headers = new Headers(cached.headers);
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Vary", "Origin");
      return new Response(cached.body, { headers, status: cached.status });
    }

    const cacheableResponse = (
      body: ArrayBuffer | string | undefined,
      headers: Headers,
      status: number,
    ) => {
      // Never edge-cache misses/errors — a pre-upload 404 with immutable
      // max-age sticks for weeks (territory-edges-v1 rollout).
      const cacheOk = status >= 200 && status < 300;
      headers.set(
        "Cache-Control",
        cacheOk
          ? env.CACHE_CONTROL || "public, max-age=86400"
          : "no-store",
      );
      const respHeaders = new Headers(headers);
      respHeaders.set("Access-Control-Allow-Origin", origin);
      respHeaders.set("Vary", "Origin");
      if (cacheOk) {
        const cacheable = new Response(body, { headers, status });
        ctx.waitUntil(cache.put(request.url, cacheable.clone()));
      }
      return new Response(body, { headers: respHeaders, status });
    };

    const headers = new Headers();
    const source = new R2Source(env, parsed.name);
    const archive = new PMTiles(source, CACHE, nativeDecompress);
    try {
      const header = await archive.getHeader();

      if (!parsed.tile) {
        headers.set("Content-Type", "application/json");
        const host = url.hostname || env.PUBLIC_HOSTNAME;
        const tilejson = await archive.getTileJson(
          `https://${host}/${parsed.name}`,
        );
        return cacheableResponse(JSON.stringify(tilejson), headers, 200);
      }

      const [z, x, y] = parsed.tile;
      if (z < header.minZoom || z > header.maxZoom) {
        return cacheableResponse(undefined, headers, 404);
      }

      const extToType: Record<string, TileType> = {
        mvt: TileType.Mvt,
        pbf: TileType.Mvt,
        png: TileType.Png,
        jpg: TileType.Jpeg,
        webp: TileType.Webp,
        avif: TileType.Avif,
      };
      const expected = extToType[parsed.ext];
      if (
        header.tileType !== expected &&
        tileTypeExt(header.tileType) !== ""
      ) {
        return cacheableResponse(
          `Bad request: requested .${parsed.ext} but archive has type ${tileTypeExt(header.tileType)}`,
          headers,
          400,
        );
      }

      const tile = await archive.getZxy(z, x, y);
      switch (header.tileType) {
        case TileType.Mvt:
          headers.set("Content-Type", "application/x-protobuf");
          break;
        case TileType.Png:
          headers.set("Content-Type", "image/png");
          break;
        case TileType.Jpeg:
          headers.set("Content-Type", "image/jpeg");
          break;
        case TileType.Webp:
          headers.set("Content-Type", "image/webp");
          break;
        default:
          break;
      }
      if (tile) return cacheableResponse(tile.data, headers, 200);
      return cacheableResponse(undefined, headers, 204);
    } catch (error) {
      if (error instanceof KeyNotFoundError) {
        return cacheableResponse("Archive not found", headers, 404);
      }
      throw error;
    }
  },
};
