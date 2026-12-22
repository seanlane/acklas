package scores

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"sean.lane.sh/api/claims"
	"zombiezen.com/go/sqlite/sqlitex"
)

// TestT10_RefreshExplainUsesRankIndexes — hard query-shape gate.
func TestT10_RefreshExplainUsesRankIndexes(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()

	tables := []struct{ table, index string }{
		{"scores_all", "scores_all_rank"},
		{"scores_hour", "scores_hour_rank"},
		{"scores_day", "scores_day_rank"},
		{"scores_week", "scores_week_rank"},
		{"scores_month", "scores_month_rank"},
	}
	for _, tc := range tables {
		plan, err := ExplainLooseIndexScan(e.conn, tc.table)
		if err != nil {
			t.Fatal(err)
		}
		lower := strings.ToLower(plan)
		if strings.Contains(lower, "distinct") {
			t.Fatalf("%s plan uses DISTINCT:\n%s", tc.table, plan)
		}
		if !strings.Contains(lower, strings.ToLower(tc.index)) && !strings.Contains(lower, "using index") {
			t.Fatalf("%s expected index seek (%s):\n%s", tc.table, tc.index, plan)
		}
	}
}

// BenchmarkT10_ApplyAndRefresh records informational baselines.
// Run: go test ./scores/ -bench BenchmarkT10 -benchtime=1x
// Timings do not fail CI (benchmarks are not part of go test ./...).
func BenchmarkT10_ApplyAndRefresh(b *testing.B) {
	e := newTestEngine(b)
	defer func() { _ = e.Close() }()
	if err := sqlitex.ExecuteTransient(e.conn, `UPDATE sweep_state SET watermark = -1;`, nil); err != nil {
		b.Fatal(err)
	}

	const n = 100_000
	b.ResetTimer()
	for bi := 0; bi < b.N; bi++ {
		b.StopTimer()
		// Fresh-ish stream each iteration: use unique IP space per b.N iter via offset.
		offset := bi * n
		b.StartTimer()

		startApply := time.Now()
		batch := make([]claims.Claim, 0, 100)
		flush := func() {
			if len(batch) == 0 {
				return
			}
			if err := e.ApplyBatch(context.Background(), batch); err != nil {
				b.Fatal(err)
			}
			batch = batch[:0]
		}
		for i := 0; i < n; i++ {
			id := offset + i
			batch = append(batch, claims.Claim{
				Ip:      fmt.Sprintf("198.51.%d.%d", (id/250)%250, id%250),
				Name:    fmt.Sprintf("u%d", id%5000),
				Colo:    []string{"SJC", "SLC", "DEN", "ORD"}[id%4],
				Country: "US",
				Region:  []string{"US-CA", "US-UT", "US-CO", "US-IL"}[id%4],
				TimeMs:  float64(1_000_000 + id*1000),
			})
			if len(batch) >= 100 {
				flush()
			}
		}
		flush()
		applyDur := time.Since(startApply)

		startRef := time.Now()
		if _, err := refreshIncrementalOnConn(e.conn); err != nil {
			b.Fatal(err)
		}
		refDur := time.Since(startRef)

		perClaimMs := float64(applyDur.Microseconds()) / float64(n) / 1000.0
		b.ReportMetric(perClaimMs, "ms/claim")
		b.ReportMetric(float64(refDur.Milliseconds()), "refresh_ms")
		b.Logf("T10 baseline: apply=%.3f ms/claim (target <5), refresh=%v (target <500ms)", perClaimMs, refDur)
	}
}
