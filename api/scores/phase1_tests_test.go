package scores

import (
	"context"
	"reflect"
	"testing"

	"sean.lane.sh/api/claims"
	"sean.lane.sh/api/scores/reference"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

func dumpScoresAll(t *testing.T, e *Engine) []reference.ScoresAllRow {
	t.Helper()
	var rows []reference.ScoresAllRow
	err := sqlitex.ExecuteTransient(e.conn, `
SELECT name, ttype, territory, ip_count, latest_ms
FROM scores_all ORDER BY ttype, territory, name;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			rows = append(rows, reference.ScoresAllRow{
				Name: stmt.ColumnText(0), TType: stmt.ColumnText(1), Territory: stmt.ColumnText(2),
				IPCount: stmt.ColumnInt64(3), LatestMs: stmt.ColumnFloat(4),
			})
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return rows
}

func assertMatchesReference(t *testing.T, e *Engine) []reference.ScoresAllRow {
	t.Helper()
	table := dumpScoresAll(t, e)
	ref, err := reference.ScoresAll(e.conn)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(table, ref) {
		t.Fatalf("scores_all != reference\ntable=%#v\nref=%#v", table, ref)
	}
	return table
}

// T2 — golden deltas sequence.
func TestT2_GoldenDeltas(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	apply := func(c claims.Claim) {
		t.Helper()
		if err := e.ApplyBatch(context.Background(), []claims.Claim{c}); err != nil {
			t.Fatal(err)
		}
	}

	// new IP
	apply(claims.Claim{Ip: "10.0.0.1", Name: "alice", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 1000})
	want := []reference.ScoresAllRow{
		{Name: "alice", TType: "colo", Territory: "SJC", IPCount: 1, LatestMs: 1000},
		{Name: "alice", TType: "country", Territory: "US", IPCount: 1, LatestMs: 1000},
		{Name: "alice", TType: "region", Territory: "US-CA", IPCount: 1, LatestMs: 1000},
	}
	if got := assertMatchesReference(t, e); !reflect.DeepEqual(got, want) {
		t.Fatalf("new IP\ngot  %#v\nwant %#v", got, want)
	}

	// steal
	apply(claims.Claim{Ip: "10.0.0.1", Name: "bob", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 2000})
	want = []reference.ScoresAllRow{
		{Name: "bob", TType: "colo", Territory: "SJC", IPCount: 1, LatestMs: 2000},
		{Name: "bob", TType: "country", Territory: "US", IPCount: 1, LatestMs: 2000},
		{Name: "bob", TType: "region", Territory: "US-CA", IPCount: 1, LatestMs: 2000},
	}
	if got := assertMatchesReference(t, e); !reflect.DeepEqual(got, want) {
		t.Fatalf("steal\ngot  %#v\nwant %#v", got, want)
	}

	// refresh <15m rejected
	apply(claims.Claim{Ip: "10.0.0.1", Name: "bob", Colo: "SLC", Country: "US", Region: "US-UT", TimeMs: 2000 + 60_000})
	if got := assertMatchesReference(t, e); !reflect.DeepEqual(got, want) {
		t.Fatalf("early refresh changed state\ngot %#v", got)
	}

	// refresh >15m + territory move
	apply(claims.Claim{Ip: "10.0.0.1", Name: "bob", Colo: "SLC", Country: "US", Region: "US-UT", TimeMs: 2000 + 900_001})
	want = []reference.ScoresAllRow{
		{Name: "bob", TType: "colo", Territory: "SLC", IPCount: 1, LatestMs: 2000 + 900_001},
		{Name: "bob", TType: "country", Territory: "US", IPCount: 1, LatestMs: 2000 + 900_001},
		{Name: "bob", TType: "region", Territory: "US-UT", IPCount: 1, LatestMs: 2000 + 900_001},
	}
	if got := assertMatchesReference(t, e); !reflect.DeepEqual(got, want) {
		t.Fatalf("late refresh\ngot  %#v\nwant %#v", got, want)
	}

	// NULL region
	apply(claims.Claim{Ip: "10.0.0.2", Name: "carol", Colo: "DEN", Country: "US", Region: "", TimeMs: 5000})
	got := assertMatchesReference(t, e)
	for _, row := range got {
		if row.Name == "carol" && row.TType == "region" {
			t.Fatalf("NULL region scored: %#v", row)
		}
	}
	foundColo, foundCountry := false, false
	for _, row := range got {
		if row.Name == "carol" && row.TType == "colo" && row.Territory == "DEN" {
			foundColo = true
		}
		if row.Name == "carol" && row.TType == "country" && row.Territory == "US" {
			foundCountry = true
		}
	}
	if !foundColo || !foundCountry {
		t.Fatalf("carol colo/country missing: %#v", got)
	}
}

// T3 — re-apply same applied batch is a total no-op on all derived tables.
func TestT3_IdempotentRedelivery(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	// Live watermarks so window/bucket deltas apply (times must sit above them).
	forceLiveWindows(t, e)

	batch := []claims.Claim{
		{Ip: "10.1.0.1", Name: "alice", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 200_000},
		{Ip: "10.1.0.2", Name: "bob", Colo: "SLC", Country: "US", Region: "US-UT", TimeMs: 300_000},
	}
	if err := e.ApplyBatch(context.Background(), batch); err != nil {
		t.Fatal(err)
	}
	before := dumpAllDerived(t, e)
	// Sanity: window + bucket tables are populated (not scores_all-only coverage).
	if len(before.Scores["scores_hour"]) == 0 || len(before.Buckets["bucket_minute"]) == 0 {
		t.Fatalf("T3 setup: expected live window/bucket rows, got %#v", before)
	}
	if err := e.ApplyBatch(context.Background(), batch); err != nil {
		t.Fatal(err)
	}
	after := dumpAllDerived(t, e)
	if !reflect.DeepEqual(before, after) {
		t.Fatalf("redelivery mutated derived tables\nbefore %#v\nafter  %#v", before, after)
	}
	assertDerivedMatchReference(t, e, "T3 after redelivery")
}

type derivedDump struct {
	Scores  map[string][]reference.ScoresAllRow
	Buckets map[string][]reference.BucketRow
}

// dumpAllDerived snapshots every scores_* and bucket_* table for byte-equality checks.
func dumpAllDerived(t *testing.T, e *Engine) derivedDump {
	t.Helper()
	out := derivedDump{
		Scores:  map[string][]reference.ScoresAllRow{},
		Buckets: map[string][]reference.BucketRow{},
	}
	for _, table := range []string{
		"scores_all", "scores_hour", "scores_day", "scores_week", "scores_month",
	} {
		rows, err := loadScoresRows(e.conn, table)
		if err != nil {
			t.Fatal(err)
		}
		out.Scores[table] = rows
	}
	for _, table := range []string{"bucket_minute", "bucket_hour", "bucket_day"} {
		rows, err := loadBucketRows(e.conn, table)
		if err != nil {
			t.Fatal(err)
		}
		out.Buckets[table] = rows
	}
	return out
}

// T5 — equal/older steal rejected; no deltas when Changes()==0.
func TestT5_GuardRejects(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()

	base := claims.Claim{Ip: "10.2.0.1", Name: "alice", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 5000}
	if err := e.ApplyBatch(context.Background(), []claims.Claim{base}); err != nil {
		t.Fatal(err)
	}
	before := dumpScoresAll(t, e)

	equalTS := base
	equalTS.Name = "eve"
	equalTS.TimeMs = 5000
	if err := e.ApplyBatch(context.Background(), []claims.Claim{equalTS}); err != nil {
		t.Fatal(err)
	}
	older := base
	older.Name = "eve"
	older.TimeMs = 4999
	if err := e.ApplyBatch(context.Background(), []claims.Claim{older}); err != nil {
		t.Fatal(err)
	}
	after := dumpScoresAll(t, e)
	if !reflect.DeepEqual(before, after) {
		t.Fatalf("rejected steals mutated scores\nbefore %#v\nafter %#v", before, after)
	}
	if name := mustClaimName(t, e, "10.2.0.1"); name != "alice" {
		t.Fatalf("name=%q", name)
	}
}

// T6 — W9 MAX repair when removing the group-max row.
func TestT6_MaxRepair(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()

	// Two IPs for alice@SJC; higher time_ms is the group max.
	if err := e.ApplyBatch(context.Background(), []claims.Claim{
		{Ip: "10.3.0.1", Name: "alice", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 1000},
		{Ip: "10.3.0.2", Name: "alice", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 9000},
	}); err != nil {
		t.Fatal(err)
	}
	// Steal the max-time IP away → remaining row should repair latest_ms to 1000.
	if err := e.ApplyBatch(context.Background(), []claims.Claim{
		{Ip: "10.3.0.2", Name: "bob", Colo: "DEN", Country: "US", Region: "US-CO", TimeMs: 10000},
	}); err != nil {
		t.Fatal(err)
	}
	got := assertMatchesReference(t, e)
	var aliceColo *reference.ScoresAllRow
	for i := range got {
		if got[i].Name == "alice" && got[i].TType == "colo" && got[i].Territory == "SJC" {
			aliceColo = &got[i]
		}
	}
	if aliceColo == nil {
		t.Fatalf("alice/SJC missing: %#v", got)
	}
	if aliceColo.IPCount != 1 || aliceColo.LatestMs != 1000 {
		t.Fatalf("W9 repair failed: %#v", *aliceColo)
	}
}

func mustClaimName(t *testing.T, e *Engine, ip string) string {
	t.Helper()
	var name string
	err := sqlitex.ExecuteTransient(e.conn, `SELECT name FROM claims WHERE ip = ?`, &sqlitex.ExecOptions{
		Args: []any{ip},
		ResultFunc: func(stmt *sqlite.Stmt) error {
			name = stmt.ColumnText(0)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return name
}
