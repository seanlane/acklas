package scores

import (
	"context"
	"testing"

	"sean.lane.sh/api/claims"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

func TestDeleteIP_AppliesNegativesAndNoOp(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)

	if err := e.ApplyBatch(context.Background(), []claims.Claim{{
		Ip: "8.8.8.8", Name: "zoe", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 200_000,
	}}); err != nil {
		t.Fatal(err)
	}
	if _, ok := scoreIPCount(t, e, "scores_all", "zoe", "colo", "SJC"); !ok {
		t.Fatal("expected scores_all before delete")
	}

	ok, err := e.DeleteIP(context.Background(), "8.8.8.8")
	if err != nil || !ok {
		t.Fatalf("DeleteIP ok=%v err=%v", ok, err)
	}
	if _, ok := scoreIPCount(t, e, "scores_all", "zoe", "colo", "SJC"); ok {
		t.Fatal("scores_all should be cleared")
	}
	if colo := claimColo(t, e, "8.8.8.8"); colo != "" {
		t.Fatal("claim should be gone")
	}

	ok, err = e.DeleteIP(context.Background(), "8.8.8.8")
	if err != nil || ok {
		t.Fatalf("noop DeleteIP ok=%v err=%v", ok, err)
	}
}

func TestDeleteName_RemovesAll(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)

	if err := e.ApplyBatch(context.Background(), []claims.Claim{
		{Ip: "9.9.9.1", Name: "spam", Colo: "DEN", Country: "US", Region: "US-CO", TimeMs: 200_000},
		{Ip: "9.9.9.2", Name: "spam", Colo: "DEN", Country: "US", Region: "US-CO", TimeMs: 210_000},
	}); err != nil {
		t.Fatal(err)
	}
	n, err := e.DeleteName(context.Background(), "spam")
	if err != nil || n != 2 {
		t.Fatalf("DeleteName n=%d err=%v", n, err)
	}
	if _, ok := scoreIPCount(t, e, "scores_all", "spam", "colo", "DEN"); ok {
		t.Fatal("expected no spam scores")
	}
}

// A1: DeleteIP of the group-max IP must W9-repair latest_ms to the survivor,
// not re-MAX to the deleted row (delete-before-negatives ordering).
func TestDeleteIP_RepairsLatestMsToSurvivor(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)

	const older, newer float64 = 100_000, 200_000
	if err := e.ApplyBatch(context.Background(), []claims.Claim{
		{Ip: "1.1.1.1", Name: "alice", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: older},
		{Ip: "1.1.1.2", Name: "alice", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: newer},
	}); err != nil {
		t.Fatal(err)
	}

	ok, err := e.DeleteIP(context.Background(), "1.1.1.2")
	if err != nil || !ok {
		t.Fatalf("DeleteIP ok=%v err=%v", ok, err)
	}

	tables := []string{"scores_all", "scores_hour", "scores_day", "scores_week", "scores_month"}
	for _, table := range tables {
		n, present := scoreIPCount(t, e, table, "alice", "colo", "SJC")
		if !present || n != 1 {
			t.Fatalf("%s ip_count=%d present=%v want 1", table, n, present)
		}
		if got := scoreLatest(t, e, table, "alice", "colo", "SJC"); got != older {
			t.Fatalf("%s latest_ms=%v want survivor %v", table, got, older)
		}
	}

	assertDerivedMatchReference(t, e, "after DeleteIP of newer IP")
}

func TestDeleteIP_RemovesClaimLog(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)

	if err := e.ApplyBatch(context.Background(), []claims.Claim{{
		Ip: "8.8.8.8", Name: "zoe", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 200_000,
	}}); err != nil {
		t.Fatal(err)
	}
	if n := countClaimLog(t, e); n != 1 {
		t.Fatalf("claim_log=%d want 1", n)
	}

	ok, err := e.DeleteIP(context.Background(), "8.8.8.8")
	if err != nil || !ok {
		t.Fatalf("DeleteIP ok=%v err=%v", ok, err)
	}
	if n := countClaimLog(t, e); n != 0 {
		t.Fatalf("claim_log=%d want 0 after delete-ip", n)
	}
	if colo := claimColo(t, e, "8.8.8.8"); colo != "" {
		t.Fatal("occupancy should be gone")
	}
}

func TestDeleteIP_WipesLeftoverLogWhenOccupancyGone(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()

	if err := sqlitex.ExecuteTransient(e.conn, `
INSERT INTO claim_log (time_ms, ip, name, country, region, colo)
VALUES (1000, '8.8.8.8', 'zoe', 'US', 'US-CA', 'SJC');`, nil); err != nil {
		t.Fatal(err)
	}

	ok, err := e.DeleteIP(context.Background(), "8.8.8.8")
	if err != nil || ok {
		t.Fatalf("DeleteIP occupancy-missing ok=%v err=%v", ok, err)
	}
	if n := countClaimLog(t, e); n != 0 {
		t.Fatalf("leftover claim_log=%d want 0", n)
	}
}

func TestDeleteName_RemovesOverwrittenLogKeepsLaterOccupant(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)

	if err := e.ApplyBatch(context.Background(), []claims.Claim{
		{Ip: "9.9.9.1", Name: "spam", Colo: "DEN", Country: "US", Region: "US-CO", TimeMs: 200_000},
	}); err != nil {
		t.Fatal(err)
	}
	if err := e.ApplyBatch(context.Background(), []claims.Claim{
		{Ip: "9.9.9.1", Name: "bob", Colo: "DEN", Country: "US", Region: "US-CO", TimeMs: 210_000},
	}); err != nil {
		t.Fatal(err)
	}

	n, err := e.DeleteName(context.Background(), "spam")
	if err != nil || n != 0 {
		t.Fatalf("DeleteName n=%d err=%v want occupancy 0", n, err)
	}
	names := readClaimLogNames(t, e)
	if !equalStrings(names, []string{"bob"}) {
		t.Fatalf("claim_log after delete-name spam=%v want [bob]", names)
	}
	if got := claimName(t, e, "9.9.9.1"); got != "bob" {
		t.Fatalf("occupancy=%q want bob", got)
	}
}

func TestDelete_ClaimLogFailureRollsBack(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)

	if err := e.ApplyBatch(context.Background(), []claims.Claim{{
		Ip: "8.8.8.8", Name: "zoe", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 200_000,
	}}); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(e.conn, `
CREATE TRIGGER claim_log_del_abort BEFORE DELETE ON claim_log
BEGIN
  SELECT RAISE(ABORT, 'claim_log delete failed');
END;`, nil); err != nil {
		t.Fatal(err)
	}

	if _, err := e.DeleteIP(context.Background(), "8.8.8.8"); err == nil {
		t.Fatal("expected DeleteIP error")
	}
	if colo := claimColo(t, e, "8.8.8.8"); colo != "SJC" {
		t.Fatalf("occupancy colo=%q want SJC after rollback", colo)
	}
	if _, ok := scoreIPCount(t, e, "scores_all", "zoe", "colo", "SJC"); !ok {
		t.Fatal("scores should remain after rollback")
	}
	if n := countClaimLog(t, e); n != 1 {
		t.Fatalf("claim_log=%d want 1 after rollback", n)
	}

	if _, err := e.DeleteName(context.Background(), "zoe"); err == nil {
		t.Fatal("expected DeleteName error")
	}
	if colo := claimColo(t, e, "8.8.8.8"); colo != "SJC" {
		t.Fatalf("occupancy colo=%q want SJC after name rollback", colo)
	}
	if n := countClaimLog(t, e); n != 1 {
		t.Fatalf("claim_log=%d want 1 after name rollback", n)
	}
}

func claimName(t *testing.T, e *Engine, ip string) string {
	t.Helper()
	var name string
	err := sqlitex.ExecuteTransient(e.conn, `SELECT name FROM claims WHERE ip = ?;`, &sqlitex.ExecOptions{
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
