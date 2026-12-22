package scores

import (
	"context"
	"testing"

	"sean.lane.sh/api/claims"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

// forceLiveWindows sets all watermarks to -1 so any non-negative bucket is live (delta tests).
func forceLiveWindows(t *testing.T, e *Engine) {
	t.Helper()
	err := sqlitex.ExecuteTransient(e.conn, `UPDATE sweep_state SET watermark = -1;`, nil)
	if err != nil {
		t.Fatal(err)
	}
}

func setWindowWM(t *testing.T, e *Engine, window string, wm int64) {
	t.Helper()
	err := sqlitex.ExecuteTransient(e.conn, `
UPDATE sweep_state SET watermark = ? WHERE window_name = ?;`, &sqlitex.ExecOptions{
		Args: []any{wm, window},
	})
	if err != nil {
		t.Fatal(err)
	}
}

func scoreIPCount(t *testing.T, e *Engine, table, name, ttype, terr string) (count int64, ok bool) {
	t.Helper()
	err := sqlitex.ExecuteTransient(e.conn, `
SELECT ip_count FROM `+table+` WHERE name=? AND ttype=? AND territory=?;`, &sqlitex.ExecOptions{
		Args: []any{name, ttype, terr},
		ResultFunc: func(stmt *sqlite.Stmt) error {
			ok = true
			count = stmt.ColumnInt64(0)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return count, ok
}

func scoreLatest(t *testing.T, e *Engine, table, name, ttype, terr string) float64 {
	t.Helper()
	var latest float64
	var ok bool
	err := sqlitex.ExecuteTransient(e.conn, `
SELECT latest_ms FROM `+table+` WHERE name=? AND ttype=? AND territory=?;`, &sqlitex.ExecOptions{
		Args: []any{name, ttype, terr},
		ResultFunc: func(stmt *sqlite.Stmt) error {
			ok = true
			latest = stmt.ColumnFloat(0)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !ok {
		t.Fatalf("missing %s row", table)
	}
	return latest
}

func bucketIPCount(t *testing.T, e *Engine, table, name, ttype, terr string, bucket int64) (count int64, ok bool) {
	t.Helper()
	err := sqlitex.ExecuteTransient(e.conn, `
SELECT ip_count FROM `+table+` WHERE name=? AND ttype=? AND territory=? AND bucket=?;`, &sqlitex.ExecOptions{
		Args: []any{name, ttype, terr, bucket},
		ResultFunc: func(stmt *sqlite.Stmt) error {
			ok = true
			count = stmt.ColumnInt64(0)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return count, ok
}

func TestWindowDeltas_LiveClaimUpdatesHourAndMinuteBucket(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)

	tMs := float64(120_000) // minute bucket 2
	if err := e.ApplyBatch(context.Background(), []claims.Claim{{
		Ip: "10.0.0.1", Name: "alice", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: tMs,
	}}); err != nil {
		t.Fatal(err)
	}

	if n, ok := scoreIPCount(t, e, "scores_hour", "alice", "colo", "SJC"); !ok || n != 1 {
		t.Fatalf("scores_hour=%d ok=%v", n, ok)
	}
	if n, ok := bucketIPCount(t, e, "bucket_minute", "alice", "colo", "SJC", 2); !ok || n != 1 {
		t.Fatalf("bucket_minute=%d ok=%v", n, ok)
	}
	if n, ok := scoreIPCount(t, e, "scores_all", "alice", "colo", "SJC"); !ok || n != 1 {
		t.Fatalf("scores_all=%d", n)
	}
}

func TestWindowDeltas_LateArrivalSkipsExpiredWindows(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)
	// Expire minute buckets <= 5 for hour window (boundary = 6*60_000).
	setWindowWM(t, e, "hour", 5)

	late := float64(5 * 60_000) // bucket 5 <= wm 5 → late for hour
	if err := e.ApplyBatch(context.Background(), []claims.Claim{{
		Ip: "10.0.0.2", Name: "bob", Colo: "SLC", Country: "US", Region: "US-UT", TimeMs: late,
	}}); err != nil {
		t.Fatal(err)
	}

	if _, ok := scoreIPCount(t, e, "scores_all", "bob", "colo", "SLC"); !ok {
		t.Fatal("expected scores_all row")
	}
	if _, ok := scoreIPCount(t, e, "scores_hour", "bob", "colo", "SLC"); ok {
		t.Fatal("late arrival must not enter scores_hour")
	}
	if _, ok := bucketIPCount(t, e, "bucket_minute", "bob", "colo", "SLC", 5); ok {
		t.Fatal("late arrival must not create bucket_minute (deletion wm=hour)")
	}
	// Day window still live (wm=-1): hour-bucket of late is 0 > -1.
	if _, ok := scoreIPCount(t, e, "scores_day", "bob", "colo", "SLC"); !ok {
		t.Fatal("expected scores_day for claim still in day window")
	}
}

func TestWindowDeltas_SameNameRefreshMovesMinuteBucket(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)

	t0 := float64(120_000) // minute 2
	t1 := float64(180_000) // minute 3 (>15m? 60s — need >15m for refresh)
	// Guard requires +15m for same-name refresh.
	t1 = t0 + 900_001 // still minute floor((120000+900001)/60000)=17

	if err := e.ApplyBatch(context.Background(), []claims.Claim{{
		Ip: "10.0.0.3", Name: "carol", Colo: "DEN", Country: "US", Region: "US-CO", TimeMs: t0,
	}}); err != nil {
		t.Fatal(err)
	}
	oldB := bucketOf(t0, bucketMinuteS)
	newB := bucketOf(t1, bucketMinuteS)
	if oldB == newB {
		t.Fatalf("test setup: buckets must differ old=%d new=%d", oldB, newB)
	}

	if err := e.ApplyBatch(context.Background(), []claims.Claim{{
		Ip: "10.0.0.3", Name: "carol", Colo: "DEN", Country: "US", Region: "US-CO", TimeMs: t1,
	}}); err != nil {
		t.Fatal(err)
	}

	if _, ok := bucketIPCount(t, e, "bucket_minute", "carol", "colo", "DEN", oldB); ok {
		t.Fatal("old minute bucket should be gone after refresh")
	}
	if n, ok := bucketIPCount(t, e, "bucket_minute", "carol", "colo", "DEN", newB); !ok || n != 1 {
		t.Fatalf("new minute bucket=%d ok=%v", n, ok)
	}
	// Group count nets to 1 (same name/territory).
	if n, ok := scoreIPCount(t, e, "scores_hour", "carol", "colo", "DEN"); !ok || n != 1 {
		t.Fatalf("scores_hour after refresh=%d", n)
	}
}

func TestWindowDeltas_W9RepairAtExactBoundary(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)
	// hour wm=1 → boundary_ms = 2*60000 = 120000; membership time_ms >= 120000
	setWindowWM(t, e, "hour", 1)
	boundary := boundaryMs(1, bucketMinuteS)

	older := boundary // exactly on boundary — still live (>=)
	newer := boundary + 30_000
	if err := e.ApplyBatch(context.Background(), []claims.Claim{
		{Ip: "10.0.0.4", Name: "dave", Colo: "SEA", Country: "US", Region: "US-WA", TimeMs: older},
		{Ip: "10.0.0.5", Name: "dave", Colo: "SEA", Country: "US", Region: "US-WA", TimeMs: newer},
	}); err != nil {
		t.Fatal(err)
	}
	if got := scoreLatest(t, e, "scores_hour", "dave", "colo", "SEA"); got != newer {
		t.Fatalf("latest before steal=%v want %v", got, newer)
	}

	// Steal the newer IP → W9 must repair to older (still >= boundary), not below.
	if err := e.ApplyBatch(context.Background(), []claims.Claim{{
		Ip: "10.0.0.5", Name: "erin", Colo: "SEA", Country: "US", Region: "US-WA", TimeMs: newer + 900_001,
	}}); err != nil {
		t.Fatal(err)
	}
	if got := scoreLatest(t, e, "scores_hour", "dave", "colo", "SEA"); got != older {
		t.Fatalf("W9 repair latest=%v want boundary claim %v", got, older)
	}
	if n, ok := scoreIPCount(t, e, "scores_hour", "dave", "colo", "SEA"); !ok || n != 1 {
		t.Fatalf("dave scores_hour count=%d", n)
	}
}

func TestWindowDeltas_SharedDayBucketServesWeekAndMonth(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)

	tMs := float64(2 * 86_400_000) // day bucket 2
	if err := e.ApplyBatch(context.Background(), []claims.Claim{{
		Ip: "10.0.0.6", Name: "fran", Colo: "LAX", Country: "US", Region: "US-CA", TimeMs: tMs,
	}}); err != nil {
		t.Fatal(err)
	}
	if n, ok := bucketIPCount(t, e, "bucket_day", "fran", "colo", "LAX", 2); !ok || n != 1 {
		t.Fatalf("bucket_day=%d", n)
	}
	if _, ok := scoreIPCount(t, e, "scores_week", "fran", "colo", "LAX"); !ok {
		t.Fatal("expected scores_week")
	}
	if _, ok := scoreIPCount(t, e, "scores_month", "fran", "colo", "LAX"); !ok {
		t.Fatal("expected scores_month")
	}
}
