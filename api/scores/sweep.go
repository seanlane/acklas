package scores

import (
	"context"
	"log"

	"github.com/cockroachdb/errors"
	"sean.lane.sh/api/scores/reference"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

// runSweep executes the expiry pass (api/AGENTS.md "Sweeper") in one BEGIN IMMEDIATE tx on the write conn.
// On any error the deferred rollback undoes decrements and watermark writes (S4).
func (e *Engine) runSweep(ctx context.Context, nowMs int64) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if nowMs == 0 {
		nowMs = e.nowUnixMilli()
	}

	if err := sqlitex.ExecuteTransient(e.conn, "BEGIN IMMEDIATE;", nil); err != nil {
		return errors.Wrap(err, "begin sweep")
	}
	committed := false
	defer func() {
		if !committed {
			_ = sqlitex.ExecuteTransient(e.conn, "ROLLBACK;", nil)
		}
	}()

	wm, err := loadSweepWatermarks(e.conn)
	if err != nil {
		return err
	}

	for _, w := range windowDefs {
		if err := ctx.Err(); err != nil {
			return err
		}
		cur := wm[w.name]
		computed := reference.FloorDiv(nowMs-w.wMs, w.bucketS)
		newWm := cur
		if computed > newWm {
			newWm = computed
		}
		if newWm == cur {
			continue
		}
		if err := sweepWindow(e.conn, w, cur, newWm); err != nil {
			return err
		}
		if err := sqlitex.ExecuteTransient(e.conn, `
UPDATE sweep_state SET watermark = ? WHERE window_name = ?;`, &sqlitex.ExecOptions{
			Args: []any{newWm, w.name},
		}); err != nil {
			return errors.Wrapf(err, "advance watermark %s", w.name)
		}
		wm[w.name] = newWm
	}

	if e.sweepBeforeCommit != nil {
		if err := e.sweepBeforeCommit(); err != nil {
			return err
		}
	}

	if err := sqlitex.ExecuteTransient(e.conn, "COMMIT;", nil); err != nil {
		return errors.Wrap(err, "commit sweep")
	}
	committed = true
	return nil
}

type bucketRow struct {
	name, ttype, territory string
	bucket                 int64
	ipCount                int64
}

func sweepWindow(conn *sqlite.Conn, w windowDef, oldWm, newWm int64) error {
	rows, err := listExpiringBuckets(conn, w.tierTable, oldWm, newWm)
	if err != nil {
		return err
	}
	newBoundary := boundaryMs(newWm, w.bucketS)
	for _, row := range rows {
		if err := decrementScoreBy(conn, w.scoresTable, row.name, row.ttype, row.territory, row.ipCount, newBoundary); err != nil {
			return err
		}
	}
	if w.deleteTier {
		err := sqlitex.ExecuteTransient(conn, `
DELETE FROM `+w.tierTable+` WHERE bucket > ? AND bucket <= ?;`, &sqlitex.ExecOptions{
			Args: []any{oldWm, newWm},
		})
		if err != nil {
			return errors.Wrapf(err, "delete expired %s", w.tierTable)
		}
	}
	return nil
}

func listExpiringBuckets(conn *sqlite.Conn, table string, oldWm, newWm int64) ([]bucketRow, error) {
	var out []bucketRow
	err := sqlitex.ExecuteTransient(conn, `
SELECT name, ttype, territory, bucket, ip_count
FROM `+table+`
WHERE bucket > ? AND bucket <= ?
ORDER BY bucket, ttype, territory, name;`, &sqlitex.ExecOptions{
		Args: []any{oldWm, newWm},
		ResultFunc: func(stmt *sqlite.Stmt) error {
			out = append(out, bucketRow{
				name:      stmt.ColumnText(0),
				ttype:     stmt.ColumnText(1),
				territory: stmt.ColumnText(2),
				bucket:    stmt.ColumnInt64(3),
				ipCount:   stmt.ColumnInt64(4),
			})
			return nil
		},
	})
	if err != nil {
		return nil, errors.Wrapf(err, "list expiring %s", table)
	}
	return out, nil
}

// decrementScoreBy subtracts delta from a scores_* row (S5 clamp). If the row survives and
// latest_ms < newBoundary, run W9 repair filtered by time_ms >= newBoundary.
func decrementScoreBy(conn *sqlite.Conn, table, name, ttype, territory string, delta int64, newBoundary float64) error {
	if delta <= 0 {
		return nil
	}
	sql := `
UPDATE ` + table + `
SET ip_count = ip_count - ?
WHERE name = ? AND ttype = ? AND territory = ?
RETURNING ip_count, latest_ms;`
	var ipCount int64
	var latestMs float64
	var found bool
	err := sqlitex.ExecuteTransient(conn, sql, &sqlitex.ExecOptions{
		Args: []any{delta, name, ttype, territory},
		ResultFunc: func(stmt *sqlite.Stmt) error {
			found = true
			ipCount = stmt.ColumnInt64(0)
			latestMs = stmt.ColumnFloat(1)
			return nil
		},
	})
	if err != nil {
		return errors.Wrapf(err, "sweep decrement %s", table)
	}
	if !found {
		// Missing score row while bucket existed — S5-ish; log and continue.
		log.Printf("sweep: missing %s row for (%s,%s,%s) while expiring buckets (S5)", table, name, ttype, territory)
		return nil
	}
	if ipCount < 0 {
		log.Printf("%s ip_count below 0 after sweep for (%s,%s,%s); clamping (S5)", table, name, ttype, territory)
		ipCount = 0
	}
	if ipCount == 0 {
		err := sqlitex.ExecuteTransient(conn, `
DELETE FROM `+table+` WHERE name = ? AND ttype = ? AND territory = ?;`, &sqlitex.ExecOptions{
			Args: []any{name, ttype, territory},
		})
		return errors.Wrapf(err, "sweep delete zero %s", table)
	}
	if latestMs < newBoundary {
		maxMs, err := maxClaimTimeConn(conn, name, ttype, territory, &newBoundary)
		if err != nil {
			return err
		}
		err = sqlitex.ExecuteTransient(conn, `
UPDATE `+table+` SET latest_ms = ? WHERE name = ? AND ttype = ? AND territory = ?;`, &sqlitex.ExecOptions{
			Args: []any{maxMs, name, ttype, territory},
		})
		return errors.Wrapf(err, "sweep W9 %s", table)
	}
	return nil
}
