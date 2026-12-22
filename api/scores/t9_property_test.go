package scores

import (
	"context"
	"fmt"
	"math/rand"
	"reflect"
	"testing"

	"sean.lane.sh/api/claims"
	"sean.lane.sh/api/scores/reference"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

// TestT9_EngineMatchesReference — T9: after randomized batches (+ sweeps),
// engine derived tables byte-match reference fullscan (shared with audit).
func TestT9_EngineMatchesReference(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)

	rng := rand.New(rand.NewSource(42))
	nowMs := int64(50_000_000) // far above early claim times after we advance

	const steps = 120
	var lastBatch []claims.Claim
	for step := 0; step < steps; step++ {
		batch := randomClaimBatch(rng, step, nowMs)
		// ~15% redeliver previous batch (idempotency / at-least-once).
		if step > 0 && rng.Intn(100) < 15 {
			batch = append([]claims.Claim(nil), lastBatch...)
		}
		lastBatch = batch

		if err := e.ApplyBatch(context.Background(), batch); err != nil {
			t.Fatalf("step %d ApplyBatch: %v", step, err)
		}
		assertDerivedMatchReference(t, e, fmt.Sprintf("after batch %d", step))

		if step > 0 && step%15 == 0 {
			// Advance wall clock so sweeper expires some early minute buckets.
			nowMs += 3_600_000
			if err := e.sweepAt(context.Background(), nowMs); err != nil {
				t.Fatalf("step %d Sweep: %v", step, err)
			}
			assertDerivedMatchReference(t, e, fmt.Sprintf("after sweep %d", step))
		}
	}
}

func randomClaimBatch(rng *rand.Rand, step int, nowMs int64) []claims.Claim {
	n := 1 + rng.Intn(5)
	names := []string{"alice", "bob", "carol", "dave", ""}
	colos := []string{"SJC", "SLC", "DEN", "ORD", ""}
	regions := []string{"US-CA", "US-UT", "US-CO", ""}
	countries := []string{"US", "CA", ""}

	out := make([]claims.Claim, 0, n+1)
	for i := 0; i < n; i++ {
		ip := fmt.Sprintf("10.%d.%d.%d", step%200, i, rng.Intn(250)+1)
		// Sometimes reuse an IP within the batch (dup).
		if i > 0 && rng.Intn(100) < 25 {
			ip = out[rng.Intn(len(out))].Ip
		}
		name := names[rng.Intn(len(names)-1)] // non-empty name required by guard? empty may fail
		if name == "" {
			name = "anon"
		}
		// Mix of live and late times relative to current watermarks (start at -1 → all live;
		// after sweeps, older times become late).
		var timeMs float64
		switch rng.Intn(4) {
		case 0: // late-ish absolute old
			timeMs = float64(rng.Intn(120_000) + 1)
		case 1: // near "now"
			timeMs = float64(nowMs - int64(rng.Intn(3_600_000)))
		default:
			timeMs = float64(nowMs - int64(rng.Intn(86_400_000)))
		}
		if timeMs < 1 {
			timeMs = 1
		}
		c := claims.Claim{
			Ip:      ip,
			Name:    name,
			Asn:     rng.Intn(1000),
			Colo:    colos[rng.Intn(len(colos))],
			Region:  regions[rng.Intn(len(regions))],
			Country: countries[rng.Intn(len(countries))],
			TimeMs:  timeMs,
		}
		out = append(out, c)
	}
	return out
}

func assertDerivedMatchReference(t *testing.T, e *Engine, label string) {
	t.Helper()
	wm, err := reference.LoadWatermarks(e.conn)
	if err != nil {
		t.Fatalf("%s watermarks: %v", label, err)
	}

	storedAll, err := loadScoresRows(e.conn, "scores_all")
	if err != nil {
		t.Fatal(err)
	}
	refAll, err := reference.ScoresAll(e.conn)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(storedAll, refAll) {
		t.Fatalf("%s scores_all drift\nstored=%#v\nref=%#v", label, storedAll, refAll)
	}

	for _, w := range reference.Windows {
		stored, err := loadScoresRows(e.conn, w.ScoresTable)
		if err != nil {
			t.Fatal(err)
		}
		ref, err := reference.ScoresWindow(e.conn, w, wm[w.Name])
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(stored, ref) {
			t.Fatalf("%s %s drift\nstored=%#v\nref=%#v", label, w.ScoresTable, stored, ref)
		}
	}

	for _, tier := range reference.Tiers {
		stored, err := loadBucketRows(e.conn, tier.Table)
		if err != nil {
			t.Fatal(err)
		}
		ref, err := reference.Buckets(e.conn, tier, wm[tier.DelWM])
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(stored, ref) {
			t.Fatalf("%s %s drift\nstored=%#v\nref=%#v", label, tier.Table, stored, ref)
		}
	}
}

func loadScoresRows(conn *sqlite.Conn, table string) ([]reference.ScoresAllRow, error) {
	var out []reference.ScoresAllRow
	err := sqlitex.ExecuteTransient(conn, `
SELECT name, ttype, territory, ip_count, latest_ms
FROM `+table+`
ORDER BY ttype, territory, name;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			out = append(out, reference.ScoresAllRow{
				Name:      stmt.ColumnText(0),
				TType:     stmt.ColumnText(1),
				Territory: stmt.ColumnText(2),
				IPCount:   stmt.ColumnInt64(3),
				LatestMs:  stmt.ColumnFloat(4),
			})
			return nil
		},
	})
	if out == nil {
		out = []reference.ScoresAllRow{}
	}
	return out, err
}

func loadBucketRows(conn *sqlite.Conn, table string) ([]reference.BucketRow, error) {
	var out []reference.BucketRow
	err := sqlitex.ExecuteTransient(conn, `
SELECT name, ttype, territory, bucket, ip_count, max_ms
FROM `+table+`
ORDER BY ttype, territory, bucket, name;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			out = append(out, reference.BucketRow{
				Name:      stmt.ColumnText(0),
				TType:     stmt.ColumnText(1),
				Territory: stmt.ColumnText(2),
				Bucket:    stmt.ColumnInt64(3),
				IPCount:   stmt.ColumnInt64(4),
				MaxMs:     stmt.ColumnFloat(5),
			})
			return nil
		},
	})
	if out == nil {
		out = []reference.BucketRow{}
	}
	return out, err
}
