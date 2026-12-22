package scores

import (
	"context"
	"testing"

	"sean.lane.sh/api/claims"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

func TestApplyBatch_GuardedUpsertChanges(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()

	base := claims.Claim{
		Ip: "10.0.0.1", Name: "alice", Asn: 1, Colo: "SJC",
		Country: "US", Region: "US-CA", TimeMs: 1_000_000,
	}
	if err := e.ApplyBatch(context.Background(), []claims.Claim{base}); err != nil {
		t.Fatal(err)
	}

	// Stale steal (older time, different name) must be a no-op.
	stale := base
	stale.Name = "eve"
	stale.TimeMs = 999_000
	if err := e.ApplyBatch(context.Background(), []claims.Claim{stale}); err != nil {
		t.Fatal(err)
	}
	if got := readClaimName(t, e); got != "alice" {
		t.Fatalf("stale steal applied: name=%q", got)
	}

	// Same-name refresh with <15m gap must be a no-op.
	early := base
	early.TimeMs = 1_000_000 + 60_000 // 1 minute later
	if err := e.ApplyBatch(context.Background(), []claims.Claim{early}); err != nil {
		t.Fatal(err)
	}
	if got := readClaimTime(t, e); got != 1_000_000 {
		t.Fatalf("early refresh applied: time_ms=%v", got)
	}

	// Same-name refresh >15m applies.
	late := base
	late.TimeMs = 1_000_000 + 900_001
	late.Colo = "SLC"
	if err := e.ApplyBatch(context.Background(), []claims.Claim{late}); err != nil {
		t.Fatal(err)
	}
	if got := readClaimTime(t, e); got != late.TimeMs {
		t.Fatalf("late refresh missing: time_ms=%v want %v", got, late.TimeMs)
	}
	if got := readClaimColo(t, e); got != "SLC" {
		t.Fatalf("colo=%q want SLC", got)
	}
}

func TestApplyBatch_ClaimLogOnAppliedUpserts(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()

	base := claims.Claim{
		Ip: "10.0.0.1", Name: "alice", Asn: 1, Colo: "SJC",
		Country: "US", Region: "US-CA", TimeMs: 1_000_000,
	}
	if err := e.ApplyBatch(context.Background(), []claims.Claim{base}); err != nil {
		t.Fatal(err)
	}
	if names := readClaimLogNames(t, e); !equalStrings(names, []string{"alice"}) {
		t.Fatalf("after first apply log=%v", names)
	}

	steal := base
	steal.Name = "bob"
	steal.TimeMs = 1_000_100
	if err := e.ApplyBatch(context.Background(), []claims.Claim{steal}); err != nil {
		t.Fatal(err)
	}
	if got := readClaimName(t, e); got != "bob" {
		t.Fatalf("occupancy=%q want bob", got)
	}
	if names := readClaimLogNames(t, e); !equalStrings(names, []string{"bob", "alice"}) {
		t.Fatalf("two names from one IP log=%v", names)
	}

	if err := e.ApplyBatch(context.Background(), []claims.Claim{steal}); err != nil {
		t.Fatal(err)
	}
	if n := countClaimLog(t, e); n != 2 {
		t.Fatalf("redelivery inserted log rows: %d", n)
	}

	early := steal
	early.TimeMs = steal.TimeMs + 60_000
	if err := e.ApplyBatch(context.Background(), []claims.Claim{early}); err != nil {
		t.Fatal(err)
	}
	if n := countClaimLog(t, e); n != 2 {
		t.Fatalf("same-name <15m inserted log rows: %d", n)
	}

	late := steal
	late.TimeMs = steal.TimeMs + 900_001
	late.Colo = "SLC"
	if err := e.ApplyBatch(context.Background(), []claims.Claim{late}); err != nil {
		t.Fatal(err)
	}
	if names := readClaimLogNames(t, e); !equalStrings(names, []string{"bob", "bob", "alice"}) {
		t.Fatalf("15m refresh log=%v", names)
	}
	if n := countChartReroutes(t, e); n != 1 {
		t.Fatalf("reroute events=%d want 1", n)
	}
}

func TestApplyBatch_ClaimLogInsertFailureRollsBack(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()

	if err := sqlitex.ExecuteTransient(e.conn, `
CREATE TRIGGER claim_log_abort BEFORE INSERT ON claim_log
BEGIN
  SELECT RAISE(ABORT, 'claim_log insert failed');
END;`, nil); err != nil {
		t.Fatal(err)
	}

	claim := claims.Claim{
		Ip: "10.0.0.1", Name: "alice", Asn: 1, Colo: "SJC",
		Country: "US", Region: "US-CA", TimeMs: 1_000_000,
	}
	if err := e.ApplyBatch(context.Background(), []claims.Claim{claim}); err == nil {
		t.Fatal("expected apply error")
	}
	if n := countTableOn(t, e.conn, "claims"); n != 0 {
		t.Fatalf("claims=%d want 0 after rollback", n)
	}
	if n := countTableOn(t, e.conn, "scores_all"); n != 0 {
		t.Fatalf("scores_all=%d want 0 after rollback", n)
	}
	if n := countClaimLog(t, e); n != 0 {
		t.Fatalf("claim_log=%d want 0 after rollback", n)
	}
}

func readClaimLogNames(t *testing.T, e *Engine) []string {
	t.Helper()
	var names []string
	err := sqlitex.ExecuteTransient(e.conn, `SELECT name FROM claim_log ORDER BY time_ms DESC, id DESC;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			names = append(names, stmt.ColumnText(0))
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return names
}

func countClaimLog(t *testing.T, e *Engine) int64 {
	t.Helper()
	return countTableOn(t, e.conn, "claim_log")
}

func countChartReroutes(t *testing.T, e *Engine) int64 {
	t.Helper()
	var n int64
	err := sqlitex.ExecuteTransient(e.conn, `SELECT COUNT(*) FROM chart_events WHERE kind='reroute';`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			n = stmt.ColumnInt64(0)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func countTableOn(t *testing.T, conn *sqlite.Conn, table string) int64 {
	t.Helper()
	var n int64
	err := sqlitex.ExecuteTransient(conn, `SELECT COUNT(*) FROM `+table+`;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			n = stmt.ColumnInt64(0)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func equalStrings(got, want []string) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}

func readClaimName(t *testing.T, e *Engine) string {
	t.Helper()
	var name string
	err := sqlitex.ExecuteTransient(e.conn, `SELECT name FROM claims WHERE ip='10.0.0.1'`, &sqlitex.ExecOptions{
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

func readClaimTime(t *testing.T, e *Engine) float64 {
	t.Helper()
	var ms float64
	err := sqlitex.ExecuteTransient(e.conn, `SELECT time_ms FROM claims WHERE ip='10.0.0.1'`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			ms = stmt.ColumnFloat(0)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return ms
}

func readClaimColo(t *testing.T, e *Engine) string {
	t.Helper()
	var colo string
	err := sqlitex.ExecuteTransient(e.conn, `SELECT colo FROM claims WHERE ip='10.0.0.1'`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			colo = stmt.ColumnText(0)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return colo
}
