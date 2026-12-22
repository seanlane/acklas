package publish

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"sort"
	"testing"
	"time"

	"sean.lane.sh/api/claims"
	"sean.lane.sh/api/db"
	"sean.lane.sh/api/scores"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

func TestBuildSnapshot_ReusedWinnersDriveFlips(t *testing.T) {
	path := filepath.Join(t.TempDir(), "reuse.db")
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
INSERT INTO scores_all (name, ttype, territory, ip_count, latest_ms) VALUES
  ('alice', 'colo', 'SJC', 2, 100),
  ('bob', 'region', 'US-UT', 1, 90),
  ('carol', 'country', 'GT', 1, 80);`, nil); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO holder_snapshot (window, ttype, territory, name) VALUES
  ('all_time', 'colo', 'SJC', 'old'),
  ('all_time', 'region', 'US-UT', 'bob'),
  ('all_time', 'country', 'GT', 'carol'),
  ('all_time', 'atlas', 'US-CA', 'should-not-flip');`, nil); err != nil {
		t.Fatal(err)
	}

	_, winners, err := scores.RefreshIncrementalWithWinners(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	listed, err := scores.ListTerritoryWinnersOnConn(conn)
	if err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(winnerKeys(winners)) != fmt.Sprint(winnerKeys(listed)) {
		t.Fatalf("reused=%v walk=%v", winnerKeys(winners), winnerKeys(listed))
	}

	snap, err := buildSnapshot(context.Background(), claims.ScoreData{}, now, winners)
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Events) != 1 || snap.Events[0].Ttype != "colo" || snap.Events[0].ID != "SJC" || snap.Events[0].To != "alice" {
		t.Fatalf("events=%#v", snap.Events)
	}
	for _, ev := range snap.Events {
		if ev.Ttype == "atlas" {
			t.Fatalf("atlas flip %#v", ev)
		}
	}
}

func winnerKeys(rows []scores.WindowTerritoryWinner) []string {
	keys := make([]string, 0, len(rows))
	for _, w := range rows {
		keys = append(keys, w.Window+"|"+w.Ttype+"|"+w.Territory+"|"+w.Name)
	}
	sort.Strings(keys)
	return keys
}

func TestMaskIP(t *testing.T) {
	cases := map[string]string{
		"203.0.113.5": "203.x.x.x",
		"1.2.3.4":     "1.x.x.x",
		"2001:db8::1": "2001:db8::",
		"":            "",
		"not-an-ip":   "not-an-ip",
	}
	for in, want := range cases {
		if got := MaskIP(in); got != want {
			t.Fatalf("MaskIP(%q)=%q want %q", in, got, want)
		}
	}
}

func TestNewPublisher_DisabledNeedsNoCreds(t *testing.T) {
	p, err := NewPublisher(Config{Enabled: false}, FeedConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if err := p.Publish(context.Background(), claims.ScoreData{}, nil); err != nil {
		t.Fatal(err)
	}
}

func TestBuildSnapshot_FieldsAndMasking(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pub.db")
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
INSERT INTO claim_log (time_ms, ip, name, country, region, colo)
VALUES (?, '203.0.113.5', 'alice', 'US', 'US-UT', 'SLC');`, &sqlitex.ExecOptions{
		Args: []any{float64(now - 1000)},
	}); err != nil {
		t.Fatal(err)
	}

	scores := claims.ScoreData{
		claims.HOUR_LABEL: {
			claims.TerritoryLabel("colo"): {{Name: "alice", Territories: "SLC", IpCount: 1, Latest: 1, Score: 1}},
		},
	}
	snap, err := BuildSnapshot(context.Background(), scores, now)
	if err != nil {
		t.Fatal(err)
	}
	if snap.SchemaVersion != 2 || snap.GeneratedAtMs != now {
		t.Fatalf("meta %#v", snap)
	}
	if snap.Events == nil {
		t.Fatal("events must be non-nil array")
	}
	if len(snap.Recents) != 1 {
		t.Fatalf("recents=%d", len(snap.Recents))
	}
	r := snap.Recents[0]
	if r.IP != "203.x.x.x" || r.Name != "alice" || r.Colo != "SLC" || r.Country != "US" || r.Region != "US-UT" {
		t.Fatalf("recent %#v", r)
	}
	raw, _ := json.Marshal(r)
	var m map[string]any
	_ = json.Unmarshal(raw, &m)
	for k := range m {
		switch k {
		case "name", "country", "region", "colo", "time_ms", "ip":
		default:
			t.Fatalf("unexpected recent field %q", k)
		}
	}
}

func TestBuildSnapshot_ClaimLogRecentsAndPrune(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pub-log.db")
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
INSERT INTO claims (ip, name, colo, country, region, time_ms)
VALUES ('203.0.113.99', 'occupancy-only', 'SLC', 'US', 'US-UT', ?);`, &sqlitex.ExecOptions{
		Args: []any{float64(now - 100)},
	}); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO claim_log (time_ms, ip, name, country, region, colo) VALUES
  (?, '203.0.113.5', 'alice', 'US', 'US-UT', 'SLC'),
  (?, '203.0.113.5', 'bob', 'US', 'US-UT', 'SLC'),
  (?, '198.51.100.9', 'old', 'US', 'US-CA', 'SJC'),
  (?, 'not-an-ip', 'dave', 'US', 'US-IL', 'ORD');`, &sqlitex.ExecOptions{
		Args: []any{
			float64(now - 2000),
			float64(now - 1000),
			float64(now - 90_000_000),
			float64(now - 500),
		},
	}); err != nil {
		t.Fatal(err)
	}

	snap, err := BuildSnapshot(context.Background(), claims.ScoreData{}, now)
	if err != nil {
		t.Fatal(err)
	}
	if snap.SchemaVersion != 2 {
		t.Fatalf("schema_version=%d", snap.SchemaVersion)
	}
	if len(snap.Recents) != 3 {
		t.Fatalf("recents=%d want 3: %#v", len(snap.Recents), snap.Recents)
	}
	if snap.Recents[0].Name != "dave" || snap.Recents[0].IP != "not-an-ip" {
		t.Fatalf("malformed %#v", snap.Recents[0])
	}
	if snap.Recents[1].Name != "bob" || snap.Recents[1].IP != "203.x.x.x" {
		t.Fatalf("bob %#v", snap.Recents[1])
	}
	if snap.Recents[2].Name != "alice" || snap.Recents[2].IP != "203.x.x.x" {
		t.Fatalf("alice %#v", snap.Recents[2])
	}

	if n := countPublishClaimLog(t, conn, `SELECT COUNT(*) FROM claim_log WHERE name='old'`); n != 0 {
		t.Fatalf("old claim_log rows=%d want 0 after prune", n)
	}
}

func TestBuildSnapshot_ClaimLogPruneFailureRollsBack(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pub-prune-fail.db")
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
INSERT INTO claim_log (time_ms, ip, name, country, region, colo)
VALUES (?, '203.0.113.5', 'old', 'US', 'US-UT', 'SLC');`, &sqlitex.ExecOptions{
		Args: []any{float64(now - 90_000_000)},
	}); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `
CREATE TRIGGER claim_log_prune_abort BEFORE DELETE ON claim_log
BEGIN
  SELECT RAISE(ABORT, 'claim_log prune failed');
END;`, nil); err != nil {
		t.Fatal(err)
	}

	if _, err := BuildSnapshot(context.Background(), claims.ScoreData{}, now); err == nil {
		t.Fatal("expected snapshot build error")
	}
	if n := countPublishClaimLog(t, conn, `SELECT COUNT(*) FROM claim_log`); n != 1 {
		t.Fatalf("claim_log=%d want 1 after failed prune", n)
	}
}

func TestClaimLogContract_ApplyThenSnapshotAndRecentClaims(t *testing.T) {
	path := filepath.Join(t.TempDir(), "contract.db")
	if err := db.InitSqlite(path); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.CloseSqlite() })

	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	e := scores.NewEngine(conn, scores.Config{})
	now := time.Now().UnixMilli()
	if err := e.ApplyBatch(context.Background(), []claims.Claim{{
		Ip: "203.0.113.5", Name: "alice", Colo: "SLC", Country: "US", Region: "US-UT", TimeMs: float64(now - 2000),
	}}); err != nil {
		t.Fatal(err)
	}
	if err := e.ApplyBatch(context.Background(), []claims.Claim{{
		Ip: "203.0.113.5", Name: "bob", Colo: "SLC", Country: "US", Region: "US-UT", TimeMs: float64(now - 1000),
	}}); err != nil {
		t.Fatal(err)
	}
	if err := e.Close(); err != nil {
		t.Fatal(err)
	}

	snap, err := BuildSnapshot(context.Background(), claims.ScoreData{}, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Recents) != 2 || snap.Recents[0].Name != "bob" || snap.Recents[1].Name != "alice" {
		t.Fatalf("snapshot recents=%#v", snap.Recents)
	}
	got, err := claims.GetRecentClaims()
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Name != "bob" || got[1].Name != "alice" {
		t.Fatalf("/recentClaims=%#v", got)
	}
	if snap.Recents[0].IP != got[0].Ip || snap.Recents[1].IP != got[1].Ip {
		t.Fatalf("mask mismatch snapshot=%#v rest=%#v", snap.Recents, got)
	}
}

func TestBuildSnapshot_RecentsCap100TableUncapped(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cap.db")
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
	for i := 0; i < 101; i++ {
		if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO claim_log (time_ms, ip, name, country, region, colo)
VALUES (?, ?, ?, 'US', 'US-UT', 'SLC');`, &sqlitex.ExecOptions{
			Args: []any{float64(now - int64(i) - 1), fmt.Sprintf("203.0.113.%d", i%250), fmt.Sprintf("n%d", i)},
		}); err != nil {
			t.Fatal(err)
		}
	}

	snap, err := BuildSnapshot(context.Background(), claims.ScoreData{}, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Recents) != 100 {
		t.Fatalf("recents=%d want 100", len(snap.Recents))
	}
	if n := countPublishClaimLog(t, conn, `SELECT COUNT(*) FROM claim_log`); n != 101 {
		t.Fatalf("claim_log=%d want 101 (JSON capped, table not)", n)
	}
}

func TestLoadRecents_SurvivesReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "reopen.db")
	if err := db.InitSqlite(path); err != nil {
		t.Fatal(err)
	}

	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UnixMilli()
	if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO claim_log (time_ms, ip, name, country, region, colo)
VALUES (?, '203.0.113.5', 'alice', 'US', 'US-UT', 'SLC');`, &sqlitex.ExecOptions{
		Args: []any{float64(now - 1000)},
	}); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()
	if err := db.CloseSqlite(); err != nil {
		t.Fatal(err)
	}

	if err := db.InitSqlite(path); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.CloseSqlite() })

	got, err := LoadRecents(context.Background(), time.Now().UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].Name != "alice" {
		t.Fatalf("reopen recents=%#v", got)
	}
}

func countPublishClaimLog(t *testing.T, conn *sqlite.Conn, q string) int64 {
	t.Helper()
	var n int64
	if err := sqlitex.ExecuteTransient(conn, q+`;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			n = stmt.ColumnInt64(0)
			return nil
		},
	}); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestLoadConfigFromEnv_Defaults(t *testing.T) {
	t.Setenv("APP_SNAPSHOT_ENABLED", "")
	t.Setenv("STATE_KEY", "")
	cfg := LoadConfigFromEnv()
	if cfg.Enabled {
		t.Fatal("default env must leave snapshot disabled")
	}
	if cfg.Key != "unified-state.json" {
		t.Fatalf("default STATE_KEY=%q", cfg.Key)
	}
}

func TestLoadConfigFromEnv_SnapshotEnabledBool(t *testing.T) {
	// Call site for config.EnvBool("APP_SNAPSHOT_ENABLED", false)
	cases := []struct {
		raw  string
		want bool
	}{
		{raw: "", want: false},
		{raw: "true", want: true},
		{raw: "1", want: true},
		{raw: "yes", want: true},
		{raw: "on", want: true},
		{raw: "YES", want: true},
		{raw: "false", want: false},
		{raw: "0", want: false},
		{raw: "no", want: false},
		{raw: "off", want: false},
		{raw: "maybe", want: false},
	}
	for _, tc := range cases {
		t.Run(tc.raw, func(t *testing.T) {
			t.Setenv("APP_SNAPSHOT_ENABLED", tc.raw)
			cfg := LoadConfigFromEnv()
			if cfg.Enabled != tc.want {
				t.Fatalf("Enabled=%v want %v for %q", cfg.Enabled, tc.want, tc.raw)
			}
		})
	}
}
