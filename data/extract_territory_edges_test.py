"""Unit tests for extract_territory_edges (no tippecanoe required)."""

from __future__ import annotations

import json
from pathlib import Path

import geopandas as gpd
from shapely.geometry import Polygon

from extract_territory_edges import extract_shared_edges, write_feature_collection


def test_shared_edge_has_left_right_ids(tmp_path: Path):
    # Two unit squares sharing the edge x=1.
    left = Polygon([(0, 0), (1, 0), (1, 1), (0, 1)])
    right = Polygon([(1, 0), (2, 0), (2, 1), (1, 1)])
    gdf = gpd.GeoDataFrame(
        {"country": ["AA", "BB"], "geometry": [left, right]},
        crs="EPSG:4326",
    )
    feats = extract_shared_edges(gdf, "country")
    assert len(feats) == 1
    props = feats[0]["properties"]
    assert props["left_id"] == "AA"
    assert props["right_id"] == "BB"
    assert props["id"] == "AA|BB"
    assert feats[0]["geometry"]["type"] in ("LineString", "MultiLineString")

    out = tmp_path / "edges.geojson"
    write_feature_collection(feats, out)
    loaded = json.loads(out.read_text())
    assert loaded["type"] == "FeatureCollection"
    assert loaded["features"][0]["properties"]["left_id"] == "AA"


def test_non_adjacent_no_edge():
    a = Polygon([(0, 0), (1, 0), (1, 1), (0, 1)])
    b = Polygon([(3, 0), (4, 0), (4, 1), (3, 1)])
    gdf = gpd.GeoDataFrame({"region": ["R1", "R2"], "geometry": [a, b]})
    assert extract_shared_edges(gdf, "region") == []


def test_three_meeting_produces_pairwise_edges():
    # A | B
    # -----
    #   C   (C touches both along bottom of A/B — simplify: only A-B share vertical)
    a = Polygon([(0, 1), (1, 1), (1, 2), (0, 2)])
    b = Polygon([(1, 1), (2, 1), (2, 2), (1, 2)])
    c = Polygon([(0, 0), (2, 0), (2, 1), (0, 1)])
    gdf = gpd.GeoDataFrame({"colo": ["A", "B", "C"], "geometry": [a, b, c]})
    feats = extract_shared_edges(gdf, "colo")
    ids = {f["properties"]["id"] for f in feats}
    assert "A|B" in ids
    assert "A|C" in ids
    assert "B|C" in ids
    for f in feats:
        assert f["properties"]["left_id"] < f["properties"]["right_id"]
