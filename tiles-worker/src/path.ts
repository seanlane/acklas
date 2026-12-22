/** Archive key in R2. `PMTILES_PATH` may contain `{name}`. */
export function pmtilesPath(name: string, setting?: string): string {
  if (setting) return setting.replaceAll("{name}", name);
  return `${name}.pmtiles`;
}

const TILE =
  /^\/(?<NAME>[0-9a-zA-Z/!\-_\.*'()]+)\/(?<Z>\d+)\/(?<X>\d+)\/(?<Y>\d+)\.(?<EXT>[a-z]+)$/;

const TILESET = /^\/(?<NAME>[0-9a-zA-Z/!\-_\.*'()]+)\.json$/;

/** MapLibre glyphs: `/fonts/{fontstack}/{range}.pbf` (fontstack may contain spaces). */
const FONT =
  /^\/fonts\/(?<STACK>.+)\/(?<RANGE>\d+-\d+)\.pbf$/;

export type TilePath =
  | { ok: true; name: string; tile?: [number, number, number]; ext: string }
  | { ok: false; name: ""; ext: "" };

export type FontPath =
  | { ok: true; fontstack: string; range: string; r2Key: string }
  | { ok: false };

/** `/fonts/IBM Plex Sans Condensed Regular/0-255.pbf` → R2 key under `fonts/`. */
export function fontPath(pathname: string): FontPath {
  const decoded = decodeURIComponent(pathname);
  const m = decoded.match(FONT);
  if (!m?.groups) return { ok: false };
  const fontstack = m.groups.STACK;
  const range = m.groups.RANGE;
  // Reject path traversal in the stack name.
  if (fontstack.includes("..") || fontstack.includes("\0")) return { ok: false };
  return {
    ok: true,
    fontstack,
    range,
    r2Key: `fonts/${fontstack}/${range}.pbf`,
  };
}

/** `/name.json` → TileJSON; `/name/z/x/y.ext` → a tile. Matches the PMTiles worker. */
export function tilePath(path: string): TilePath {
  const tileMatch = path.match(TILE);
  if (tileMatch?.groups) {
    const g = tileMatch.groups;
    return {
      ok: true,
      name: g.NAME,
      tile: [Number(g.Z), Number(g.X), Number(g.Y)],
      ext: g.EXT,
    };
  }
  const tilesetMatch = path.match(TILESET);
  if (tilesetMatch?.groups) {
    return { ok: true, name: tilesetMatch.groups.NAME, ext: "json" };
  }
  return { ok: false, name: "", ext: "" };
}
