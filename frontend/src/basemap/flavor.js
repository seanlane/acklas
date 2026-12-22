// acklas "chart" flavor for @protomaps/basemaps (style package v5).
// Every value here is derived from the tokens in tokens.css.
// The basemap is paper: it must never carry a color that could be read as ownership.

const PAPER = "#fbf9f2";   // --paper
const WATER = "#dce9f1";   // --water
const FOG   = "#efece2";   // --fog
const HAIR  = "#c9c5b6";   // --hair
const MUTED = "#5d5a4c";   // --muted

// Neutral ramps between paper and hair, used for landuse and roads.
const P1 = "#f7f5ec";
const P2 = "#f3f0e6";
const P3 = "#ede9dd";
const P4 = "#e4e0d3";
const P5 = "#d8d4c6";

export const chart = {
  background: PAPER,
  earth: PAPER,

  // Landuse: barely-there tints. Structure, not color.
  park_a: P1, park_b: P1,
  wood_a: P2, wood_b: P2,
  scrub_a: P1, scrub_b: P1,
  hospital: P1, school: P1, industrial: P2, zoo: P1, military: P2,
  pedestrian: P1, pier: P3,
  sand: P1, beach: P2, glacier: "#f8f7f2",
  aerodrome: P2, runway: P4,
  buildings: FOG,
  water: WATER,

  // Roads: a gray ramp with paper casings. Highways are the darkest line on the base,
  // and they still sit well below --hair so territory borders always win.
  highway: P5, highway_casing_early: PAPER, highway_casing_late: PAPER,
  major: P4,   major_casing_early: PAPER,   major_casing_late: PAPER,
  minor_a: P3, minor_b: P2, minor_casing: PAPER,
  link: P4,    link_casing: PAPER,
  other: P2,   minor_service: P2, minor_service_casing: PAPER,
  railway: P4,

  tunnel_highway: P3, tunnel_highway_casing: PAPER,
  tunnel_major: P2,   tunnel_major_casing: PAPER,
  tunnel_minor: P1,   tunnel_minor_casing: PAPER,
  tunnel_link: P2,    tunnel_link_casing: PAPER,
  tunnel_other: P1,   tunnel_other_casing: PAPER,

  bridges_highway: P5, bridges_highway_casing: PAPER,
  bridges_major: P4,   bridges_major_casing: PAPER,
  bridges_minor: P3,   bridges_minor_casing: PAPER,
  bridges_link: P4,    bridges_link_casing: PAPER,
  bridges_other: P2,   bridges_other_casing: PAPER,

  // Admin boundaries on the base are the same tone as an unclaimed territory edge.
  // The game's own territory layer draws the boundaries that matter.
  boundaries: "#b7b19c",

  // Labels: --muted ink on paper halos. Nothing bolder than the game's banners.
  city_label: MUTED,       city_label_halo: PAPER,
  subplace_label: "#8a8677", subplace_label_halo: PAPER,
  state_label: "#8a8677",  state_label_halo: PAPER,
  country_label: "#6b6858",
  ocean_label: "#8fa3b3",
  roads_label_major: "#8a8677", roads_label_major_halo: PAPER,
  roads_label_minor: "#a29e8f", roads_label_minor_halo: PAPER,
  address_label: "#a29e8f",     address_label_halo: PAPER,

  // Low-zoom landcover, all neutral. The world at z2 is paper with water on it.
  landcover: {
    barren: P1, farmland: P1, forest: P2, glacier: "#f8f7f2",
    grassland: P1, scrub: P1, urban_area: P3,
  },

  // Fonts. These names must exist in the glyphs endpoint (see README §4).
  // Until the Plex fontstack is built, swap for "Noto Sans Regular" / "Noto Sans Medium" / "Noto Sans Italic".
  regular: "IBM Plex Sans Condensed Regular",
  bold: "IBM Plex Sans Condensed SemiBold",
  italic: "IBM Plex Sans Condensed Italic",
};

export default chart;
