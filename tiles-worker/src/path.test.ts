import { describe, expect, it } from "vitest";
import { fontPath, pmtilesPath, tilePath } from "./path";

describe("tilePath", () => {
  it("parses a tile", () => {
    expect(tilePath("/basemap-v1/0/0/0.mvt")).toEqual({
      ok: true,
      name: "basemap-v1",
      tile: [0, 0, 0],
      ext: "mvt",
    });
  });

  it("parses TileJSON", () => {
    expect(tilePath("/basemap-v1.json")).toEqual({
      ok: true,
      name: "basemap-v1",
      ext: "json",
    });
  });

  it("rejects junk", () => {
    expect(tilePath("/")).toEqual({ ok: false, name: "", ext: "" });
    expect(tilePath("/basemap-v1")).toEqual({ ok: false, name: "", ext: "" });
  });
});

describe("pmtilesPath", () => {
  it("defaults to {name}.pmtiles", () => {
    expect(pmtilesPath("basemap-v1")).toBe("basemap-v1.pmtiles");
  });

  it("honors a template", () => {
    expect(pmtilesPath("basemap-v1", "archives/{name}.pmtiles")).toBe(
      "archives/basemap-v1.pmtiles",
    );
  });
});

describe("fontPath", () => {
  it("parses a glyph range", () => {
    expect(
      fontPath("/fonts/IBM%20Plex%20Sans%20Condensed%20Regular/0-255.pbf"),
    ).toEqual({
      ok: true,
      fontstack: "IBM Plex Sans Condensed Regular",
      range: "0-255",
      r2Key: "fonts/IBM Plex Sans Condensed Regular/0-255.pbf",
    });
  });

  it("rejects traversal and non-font paths", () => {
    expect(fontPath("/fonts/../etc/0-255.pbf").ok).toBe(false);
    expect(fontPath("/basemap-v1/0/0/0.mvt").ok).toBe(false);
  });
});
