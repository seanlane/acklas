/** Shared MapLibre CSS for map routes (Main via MapComponent, Territory/User). Not imported at entry. */
import 'maplibre-gl/dist/maplibre-gl.css';
import './mapStyles.css';

/**
 * Extra credit for game territory polygons. Tile source attribution (Protomaps/OSM)
 * comes from the chart style; this line covers our Overture-derived boundaries.
 */
export const BASEMAP_ATTRIBUTION =
  'boundaries <a href="https://overturemaps.org/">Overture Maps</a> &middot; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
