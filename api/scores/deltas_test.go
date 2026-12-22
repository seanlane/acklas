package scores

import (
	"bytes"
	"context"
	"log"
	"reflect"
	"strings"
	"testing"

	"sean.lane.sh/api/claims"
	"sean.lane.sh/api/scores/reference"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

func readScoresAllSorted(t *testing.T, e *Engine) []reference.ScoresAllRow {
	t.Helper()
	rows, err := reference.ScoresAll(e.conn)
	if err != nil {
		t.Fatal(err)
	}
	// Compare engine table to reference from claims.
	var table []reference.ScoresAllRow
	err = sqlitex.ExecuteTransient(e.conn, `
SELECT name, ttype, territory, ip_count, latest_ms
FROM scores_all ORDER BY ttype, territory, name;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			table = append(table, reference.ScoresAllRow{
				Name:      stmt.ColumnText(0),
				TType:     stmt.ColumnText(1),
				Territory: stmt.ColumnText(2),
				IPCount:   stmt.ColumnInt64(3),
				LatestMs:  stmt.ColumnFloat(4),
			})
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(table, rows) {
		t.Fatalf("scores_all drifted from reference\ntable: %#v\nref:   %#v", table, rows)
	}
	return table
}

func TestApplyBatch_GoldenDeltas(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()

	apply := func(cs ...claims.Claim) {
		t.Helper()
		if err := e.ApplyBatch(context.Background(), cs); err != nil {
			t.Fatal(err)
		}
	}

	// New IP
	apply(claims.Claim{Ip: "1.0.0.1", Name: "alice", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 1000})
	got := readScoresAllSorted(t, e)
	if len(got) != 3 {
		t.Fatalf("after new IP: %#v", got)
	}

	// Second IP same groups
	apply(claims.Claim{Ip: "1.0.0.2", Name: "alice", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 2000})
	got = readScoresAllSorted(t, e)
	for _, row := range got {
		if row.Name == "alice" && row.TType == "colo" && row.IPCount != 2 {
			t.Fatalf("expected ip_count=2 got %#v", row)
		}
	}

	// Steal by bob (newer)
	apply(claims.Claim{Ip: "1.0.0.1", Name: "bob", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 3000})
	got = readScoresAllSorted(t, e)
	_ = got
	readScoresAllSorted(t, e) // must match reference after steal

	// Refresh <15m rejected
	apply(claims.Claim{Ip: "1.0.0.1", Name: "bob", Colo: "SLC", Country: "US", Region: "US-UT", TimeMs: 3000 + 60_000})
	if colo := claimColo(t, e, "1.0.0.1"); colo != "SJC" {
		t.Fatalf("early refresh applied colo=%s", colo)
	}
	readScoresAllSorted(t, e)

	// Refresh >15m + territory move
	apply(claims.Claim{Ip: "1.0.0.1", Name: "bob", Colo: "SLC", Country: "US", Region: "US-UT", TimeMs: 3000 + 900_001})
	if colo := claimColo(t, e, "1.0.0.1"); colo != "SLC" {
		t.Fatalf("late refresh colo=%s", colo)
	}
	readScoresAllSorted(t, e)

	// NULL region: only colo+country deltas
	apply(claims.Claim{Ip: "1.0.0.3", Name: "carol", Colo: "DEN", Country: "US", Region: "", TimeMs: 5000})
	got = readScoresAllSorted(t, e)
	for _, row := range got {
		if row.Name == "carol" && row.TType == "region" {
			t.Fatalf("NULL region should not score: %#v", row)
		}
	}
}

// Missing derived score row on negative delta: log context, still commit identically to reference.
func TestDecrementScoreRow_MissingRowBreadcrumb(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)

	if err := e.ApplyBatch(context.Background(), []claims.Claim{{
		Ip: "10.9.9.1", Name: "alice", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 200_000,
	}}); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"scores_all", "scores_hour", "scores_day", "scores_week", "scores_month"} {
		if err := sqlitex.ExecuteTransient(e.conn, `DELETE FROM `+table+` WHERE name = 'alice';`, nil); err != nil {
			t.Fatal(err)
		}
	}

	var buf bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&buf)
	t.Cleanup(func() { log.SetOutput(prev) })

	steal := claims.Claim{Ip: "10.9.9.1", Name: "bob", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 300_000}
	if err := e.ApplyBatch(context.Background(), []claims.Claim{steal}); err != nil {
		t.Fatalf("steal with missing derived rows must still commit: %v", err)
	}
	logs := buf.String()
	if !strings.Contains(logs, "missing derived row") ||
		!strings.Contains(logs, "scores_all") ||
		!strings.Contains(logs, "alice") ||
		!strings.Contains(logs, "colo") ||
		!strings.Contains(logs, "SJC") {
		t.Fatalf("expected breadcrumb with table/name/ttype/territory, got %q", logs)
	}
	if n, ok := scoreIPCount(t, e, "scores_all", "bob", "colo", "SJC"); !ok || n != 1 {
		t.Fatalf("bob scores_all after commit: n=%d ok=%v", n, ok)
	}
	if _, ok := scoreIPCount(t, e, "scores_all", "alice", "colo", "SJC"); ok {
		t.Fatal("alice scores_all should remain absent")
	}
	// Identical commit outcome: derived tables match claims reference (same as a clean steal).
	assertDerivedMatchReference(t, e, "after missing-row breadcrumb steal")
}

func claimColo(t *testing.T, e *Engine, ip string) string {
	t.Helper()
	var colo string
	err := sqlitex.ExecuteTransient(e.conn, `SELECT colo FROM claims WHERE ip = ?`, &sqlitex.ExecOptions{
		Args: []any{ip},
		ResultFunc: func(stmt *sqlite.Stmt) error {
			if stmt.ColumnType(0) != sqlite.TypeNull {
				colo = stmt.ColumnText(0)
			}
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return colo
}
