package audit

import (
	"fmt"
	"io"
	"os"
	"sort"
	"time"

	"github.com/cockroachdb/errors"
	"sean.lane.sh/api/scores/reference"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

// RunAudit opens dbPath read-only, compares all derived tables to reference under one
// deferred read transaction (A2a), prints a deterministic human diff to stdout, and
// returns a non-nil error when drift is detected (nonzero process exit).
func RunAudit(dbPath string) error {
	return RunAuditTo(dbPath, os.Stdout)
}

// RunAuditTo is like RunAudit but writes the report to w (tests).
func RunAuditTo(dbPath string, w io.Writer) error {
	conn, err := sqlite.OpenConn(dbPath, sqlite.OpenReadOnly)
	if err != nil {
		return errors.Wrap(err, "open db read-only")
	}
	defer conn.Close()

	if err := sqlitex.ExecuteTransient(conn, `BEGIN DEFERRED;`, nil); err != nil {
		return errors.Wrap(err, "begin deferred read tx")
	}
	defer func() { _ = sqlitex.ExecuteTransient(conn, `ROLLBACK;`, nil) }()

	wm, err := reference.LoadWatermarks(conn)
	if err != nil {
		return err
	}

	var allDiffs []string

	storedAll, err := loadScoresTable(conn, "scores_all")
	if err != nil {
		return err
	}
	refAll, err := reference.ScoresAll(conn)
	if err != nil {
		return errors.Wrap(err, "reference.ScoresAll")
	}
	allDiffs = append(allDiffs, prefixDiffs("scores_all", diffScores(storedAll, refAll))...)

	for _, win := range reference.Windows {
		stored, err := loadScoresTable(conn, win.ScoresTable)
		if err != nil {
			return err
		}
		ref, err := reference.ScoresWindow(conn, win, wm[win.Name])
		if err != nil {
			return errors.Wrapf(err, "reference %s", win.ScoresTable)
		}
		allDiffs = append(allDiffs, prefixDiffs(win.ScoresTable, diffScores(stored, ref))...)
	}

	for _, tier := range reference.Tiers {
		stored, err := loadBucketTable(conn, tier.Table)
		if err != nil {
			return err
		}
		ref, err := reference.Buckets(conn, tier, wm[tier.DelWM])
		if err != nil {
			return errors.Wrapf(err, "reference %s", tier.Table)
		}
		allDiffs = append(allDiffs, prefixDiffs(tier.Table, diffBuckets(stored, ref))...)
	}

	if len(allDiffs) == 0 {
		fmt.Fprintln(w, "audit ok: scores_all, scores_*, bucket_* match reference")
		return nil
	}
	fmt.Fprintf(w, "audit DRIFT: %d difference(s)\n", len(allDiffs))
	for _, d := range allDiffs {
		fmt.Fprintln(w, d)
	}
	return errors.Newf("derived tables drifted (%d diffs)", len(allDiffs))
}

func prefixDiffs(table string, diffs []string) []string {
	out := make([]string, len(diffs))
	for i, d := range diffs {
		out[i] = table + " " + d
	}
	return out
}

type scoreKey struct {
	Name, TType, Territory string
}

type scoreVal struct {
	IPCount  int64
	LatestMs float64
}

func loadScoresTable(conn *sqlite.Conn, table string) (map[scoreKey]scoreVal, error) {
	out := make(map[scoreKey]scoreVal)
	err := sqlitex.ExecuteTransient(conn, `
SELECT name, ttype, territory, ip_count, latest_ms FROM `+table+`;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			k := scoreKey{stmt.ColumnText(0), stmt.ColumnText(1), stmt.ColumnText(2)}
			out[k] = scoreVal{stmt.ColumnInt64(3), stmt.ColumnFloat(4)}
			return nil
		},
	})
	return out, errors.Wrapf(err, "load %s", table)
}

func diffScores(stored map[scoreKey]scoreVal, ref []reference.ScoresAllRow) []string {
	refMap := make(map[scoreKey]scoreVal, len(ref))
	for _, r := range ref {
		refMap[scoreKey{r.Name, r.TType, r.Territory}] = scoreVal{r.IPCount, r.LatestMs}
	}
	var keys []scoreKey
	seen := make(map[scoreKey]struct{})
	for k := range stored {
		keys = append(keys, k)
		seen[k] = struct{}{}
	}
	for k := range refMap {
		if _, ok := seen[k]; !ok {
			keys = append(keys, k)
		}
	}
	sort.Slice(keys, func(i, j int) bool {
		a, b := keys[i], keys[j]
		if a.TType != b.TType {
			return a.TType < b.TType
		}
		if a.Territory != b.Territory {
			return a.Territory < b.Territory
		}
		return a.Name < b.Name
	})

	var diffs []string
	for _, k := range keys {
		s, sok := stored[k]
		r, rok := refMap[k]
		switch {
		case sok && !rok:
			diffs = append(diffs, fmt.Sprintf("- extra  %s/%s/%s ip_count=%d latest_ms=%v", k.TType, k.Territory, k.Name, s.IPCount, s.LatestMs))
		case !sok && rok:
			diffs = append(diffs, fmt.Sprintf("- missing %s/%s/%s ip_count=%d latest_ms=%v", k.TType, k.Territory, k.Name, r.IPCount, r.LatestMs))
		case s != r:
			diffs = append(diffs, fmt.Sprintf("- mismatch %s/%s/%s stored={ip_count:%d latest_ms:%v} ref={ip_count:%d latest_ms:%v}",
				k.TType, k.Territory, k.Name, s.IPCount, s.LatestMs, r.IPCount, r.LatestMs))
		}
	}
	return diffs
}

type bucketKey struct {
	Name, TType, Territory string
	Bucket                 int64
}

type bucketVal struct {
	IPCount int64
	MaxMs   float64
}

func loadBucketTable(conn *sqlite.Conn, table string) (map[bucketKey]bucketVal, error) {
	out := make(map[bucketKey]bucketVal)
	err := sqlitex.ExecuteTransient(conn, `
SELECT name, ttype, territory, bucket, ip_count, max_ms FROM `+table+`;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			k := bucketKey{stmt.ColumnText(0), stmt.ColumnText(1), stmt.ColumnText(2), stmt.ColumnInt64(3)}
			out[k] = bucketVal{stmt.ColumnInt64(4), stmt.ColumnFloat(5)}
			return nil
		},
	})
	return out, errors.Wrapf(err, "load %s", table)
}

func diffBuckets(stored map[bucketKey]bucketVal, ref []reference.BucketRow) []string {
	refMap := make(map[bucketKey]bucketVal, len(ref))
	for _, r := range ref {
		refMap[bucketKey{r.Name, r.TType, r.Territory, r.Bucket}] = bucketVal{r.IPCount, r.MaxMs}
	}
	var keys []bucketKey
	seen := make(map[bucketKey]struct{})
	for k := range stored {
		keys = append(keys, k)
		seen[k] = struct{}{}
	}
	for k := range refMap {
		if _, ok := seen[k]; !ok {
			keys = append(keys, k)
		}
	}
	sort.Slice(keys, func(i, j int) bool {
		a, b := keys[i], keys[j]
		if a.TType != b.TType {
			return a.TType < b.TType
		}
		if a.Territory != b.Territory {
			return a.Territory < b.Territory
		}
		if a.Bucket != b.Bucket {
			return a.Bucket < b.Bucket
		}
		return a.Name < b.Name
	})

	var diffs []string
	for _, k := range keys {
		s, sok := stored[k]
		r, rok := refMap[k]
		switch {
		case sok && !rok:
			diffs = append(diffs, fmt.Sprintf("- extra  %s/%s/%s bucket=%d ip_count=%d max_ms=%v", k.TType, k.Territory, k.Name, k.Bucket, s.IPCount, s.MaxMs))
		case !sok && rok:
			diffs = append(diffs, fmt.Sprintf("- missing %s/%s/%s bucket=%d ip_count=%d max_ms=%v", k.TType, k.Territory, k.Name, k.Bucket, r.IPCount, r.MaxMs))
		case s != r:
			diffs = append(diffs, fmt.Sprintf("- mismatch %s/%s/%s bucket=%d stored={ip_count:%d max_ms:%v} ref={ip_count:%d max_ms:%v}",
				k.TType, k.Territory, k.Name, k.Bucket, s.IPCount, s.MaxMs, r.IPCount, r.MaxMs))
		}
	}
	return diffs
}

// RunRebuild recreates all derived aggregates from claims under BEGIN EXCLUSIVE (API must be stopped).
func RunRebuild(dbPath string) error {
	return RunRebuildAt(dbPath, time.Now().UnixMilli())
}

// RunRebuildAt is RunRebuild with an injectable now_ms (tests).
func RunRebuildAt(dbPath string, nowMs int64) error {
	conn, err := sqlite.OpenConn(dbPath, sqlite.OpenReadWrite)
	if err != nil {
		return errors.Wrap(err, "open db read-write")
	}
	defer conn.Close()

	if err := sqlitex.ExecuteTransient(conn, `PRAGMA busy_timeout=100;`, nil); err != nil {
		return errors.Wrap(err, "set busy_timeout")
	}
	if err := sqlitex.ExecuteTransient(conn, `BEGIN EXCLUSIVE;`, nil); err != nil {
		return errors.Wrap(err, "BEGIN EXCLUSIVE refused (is the API still running?)")
	}
	committed := false
	defer func() {
		if !committed {
			_ = sqlitex.ExecuteTransient(conn, `ROLLBACK;`, nil)
		}
	}()

	for _, table := range []string{
		"scores_all", "scores_hour", "scores_day", "scores_week", "scores_month",
		"bucket_minute", "bucket_hour", "bucket_day", "sweep_state",
	} {
		if err := sqlitex.ExecuteTransient(conn, `DELETE FROM `+table+`;`, nil); err != nil {
			return errors.Wrapf(err, "clear %s", table)
		}
	}

	watermarks := map[string]int64{}
	for _, w := range reference.Windows {
		wm := reference.FloorDiv(nowMs-w.WMs, w.BucketS)
		watermarks[w.Name] = wm
		if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO sweep_state (window_name, watermark) VALUES (?, ?);`, &sqlitex.ExecOptions{
			Args: []any{w.Name, wm},
		}); err != nil {
			return errors.Wrapf(err, "init sweep_state %s", w.Name)
		}
	}

	for _, dim := range reference.AllTimeDimensions {
		sql := fmt.Sprintf(`
INSERT INTO scores_all (name, ttype, territory, ip_count, latest_ms)
SELECT name, '%[1]s', %[1]s, COUNT(1), MAX(time_ms)
FROM claims WHERE %[1]s IS NOT NULL
GROUP BY name, %[1]s;`, dim)
		if err := sqlitex.ExecuteTransient(conn, sql, nil); err != nil {
			return errors.Wrapf(err, "backfill scores_all %s", dim)
		}
	}

	for _, w := range reference.Windows {
		boundary := reference.BoundaryMs(watermarks[w.Name], w.BucketS)
		for _, dim := range reference.AllTimeDimensions {
			sql := fmt.Sprintf(`
INSERT INTO %[1]s (name, ttype, territory, ip_count, latest_ms)
SELECT name, '%[2]s', %[2]s, COUNT(1), MAX(time_ms)
FROM claims
WHERE %[2]s IS NOT NULL AND time_ms >= ?
GROUP BY name, %[2]s;`, w.ScoresTable, dim)
			if err := sqlitex.ExecuteTransient(conn, sql, &sqlitex.ExecOptions{Args: []any{boundary}}); err != nil {
				return errors.Wrapf(err, "backfill %s/%s", w.ScoresTable, dim)
			}
		}
	}

	for _, tier := range reference.Tiers {
		delWM := watermarks[tier.DelWM]
		for _, dim := range reference.AllTimeDimensions {
			sql := fmt.Sprintf(`
INSERT INTO %[1]s (name, ttype, territory, bucket, ip_count, max_ms)
SELECT name, '%[2]s', %[2]s, CAST(time_ms / %[3]d AS INTEGER), COUNT(1), MAX(time_ms)
FROM claims
WHERE %[2]s IS NOT NULL
  AND CAST(time_ms / %[3]d AS INTEGER) > %[4]d
GROUP BY name, %[2]s, CAST(time_ms / %[3]d AS INTEGER);`, tier.Table, dim, tier.S, delWM)
			if err := sqlitex.ExecuteTransient(conn, sql, nil); err != nil {
				return errors.Wrapf(err, "backfill %s/%s", tier.Table, dim)
			}
		}
	}

	if err := sqlitex.ExecuteTransient(conn, `COMMIT;`, nil); err != nil {
		return errors.Wrap(err, "commit rebuild")
	}
	committed = true
	return nil
}
