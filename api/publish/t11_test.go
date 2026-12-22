package publish

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"sean.lane.sh/api/claims"
	"sean.lane.sh/api/db"
	"zombiezen.com/go/sqlite/sqlitex"
)

var timeKeys = []string{"hour", "day", "week", "month", "all_time"}

// physicalGeoKeys are the SQLite ttypes; atlas is a derived snapshot grain.
var physicalGeoKeys = []string{"colo", "region", "country"}
var geoKeys = []string{"colo", "region", "country", "atlas"}
var scoreFields = []string{"name", "territories", "ip_count", "latest", "score"}
var recentFields = []string{"name", "country", "region", "colo", "time_ms", "ip"}

// TestT11_SnapshotContract — unified-state.json schema_version 2.
func TestT11_SnapshotContract(t *testing.T) {
	path := filepath.Join(t.TempDir(), "t11.db")
	if err := db.InitSqlite(path); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.CloseSqlite() })

	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	now := int64(1_700_000_000_000)
	if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO claim_log (time_ms, ip, name, country, region, colo) VALUES
  (?, '203.0.113.5', 'alice', 'US', 'US-CA', 'SJC'),
  (?, '2001:db8:abcd::1', 'bob', 'US', 'US-UT', 'SLC');`, &sqlitex.ExecOptions{
		Args: []any{float64(now - 1000), float64(now - 2000)},
	}); err != nil {
		t.Fatal(err)
	}

	scores := fullScoreData()
	snap, err := BuildSnapshot(context.Background(), scores, now)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(snap)
	if err != nil {
		t.Fatal(err)
	}

	var top map[string]json.RawMessage
	if err := json.Unmarshal(raw, &top); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"schema_version", "generated_at_ms", "scores", "recents", "events"} {
		if _, ok := top[k]; !ok {
			t.Fatalf("missing top-level key %q", k)
		}
	}
	if snap.SchemaVersion != 2 {
		t.Fatalf("schema_version=%d", snap.SchemaVersion)
	}
	if snap.Events == nil {
		t.Fatal("events nil")
	}
	if snap.GeneratedAtMs != now {
		t.Fatalf("generated_at_ms=%d", snap.GeneratedAtMs)
	}

	var scoresMap map[string]map[string][]map[string]any
	if err := json.Unmarshal(top["scores"], &scoresMap); err != nil {
		t.Fatal(err)
	}
	for _, tk := range timeKeys {
		byGeo, ok := scoresMap[tk]
		if !ok {
			t.Fatalf("missing time key %q", tk)
		}
		for _, gk := range geoKeys {
			rows, ok := byGeo[gk]
			if !ok {
				t.Fatalf("missing geo key %s/%s", tk, gk)
			}
			for _, row := range rows {
				for _, f := range scoreFields {
					if _, ok := row[f]; !ok {
						t.Fatalf("score missing field %q in %s/%s", f, tk, gk)
					}
				}
			}
		}
	}

	if len(snap.Recents) != 2 {
		t.Fatalf("recents=%d want 2", len(snap.Recents))
	}
	var ipv4, ipv6 string
	for _, r := range snap.Recents {
		rawR, _ := json.Marshal(r)
		var m map[string]any
		_ = json.Unmarshal(rawR, &m)
		for k := range m {
			found := false
			for _, f := range recentFields {
				if k == f {
					found = true
					break
				}
			}
			if !found {
				t.Fatalf("unexpected recent field %q", k)
			}
		}
		for _, f := range recentFields {
			if _, ok := m[f]; !ok {
				t.Fatalf("recent missing %q", f)
			}
		}
		switch r.Name {
		case "alice":
			ipv4 = r.IP
		case "bob":
			ipv6 = r.IP
		}
	}
	if ipv4 != "203.x.x.x" {
		t.Fatalf("IPv4 mask=%q", ipv4)
	}
	if ipv6 != "2001:db8::" {
		t.Fatalf("IPv6 mask=%q want 2001:db8::", ipv6)
	}

	// Committed FE fixture must unmarshal into the same publisher Snapshot type (field names).
	fixture := loadUnifiedStateFixture(t)
	var fromFixture Snapshot
	if err := json.Unmarshal(fixture, &fromFixture); err != nil {
		t.Fatalf("FE fixture into Snapshot: %v", err)
	}
	if fromFixture.SchemaVersion != 1 {
		t.Fatal("fixture schema_version")
	}
	// Schema-v1 FE fixture stays on physical grains only (back-compat); atlas is
	// asserted on fresh BuildSnapshot output via geoKeys above.
	for _, tk := range timeKeys {
		if _, ok := fromFixture.Scores[claims.TimeLabel(tk)]; !ok {
			t.Fatalf("fixture missing scores[%s]", tk)
		}
		for _, gk := range physicalGeoKeys {
			if _, ok := fromFixture.Scores[claims.TimeLabel(tk)][claims.TerritoryLabel(gk)]; !ok {
				t.Fatalf("fixture missing scores[%s][%s]", tk, gk)
			}
		}
	}
	if len(fromFixture.Recents) < 1 {
		t.Fatal("fixture recents empty")
	}
	for _, r := range fromFixture.Recents {
		if r.IP == "203.0.113.5" {
			t.Fatal("fixture must store masked IPv4, not raw")
		}
	}
}

func fullScoreData() claims.ScoreData {
	row := claims.Score{Name: "alice", Territories: "SJC", IpCount: 1, Latest: 1, Score: 1}
	empty := []claims.Score{}
	one := []claims.Score{row}
	out := claims.ScoreData{}
	for _, tk := range timeKeys {
		out[claims.TimeLabel(tk)] = map[claims.TerritoryLabel][]claims.Score{}
		for _, gk := range geoKeys {
			if tk == "hour" && gk == "colo" {
				out[claims.TimeLabel(tk)][claims.TerritoryLabel(gk)] = one
			} else {
				out[claims.TimeLabel(tk)][claims.TerritoryLabel(gk)] = empty
			}
		}
	}
	return out
}

func loadUnifiedStateFixture(t *testing.T) []byte {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller")
	}
	// api/publish → repo root → frontend fixture
	p := filepath.Join(filepath.Dir(file), "..", "..", "frontend", "src", "test", "fixtures", "unified-state.v1.json")
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
