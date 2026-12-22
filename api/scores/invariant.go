package scores

import (
	"context"
	"log"

	"github.com/cockroachdb/errors"
	"sean.lane.sh/api/db"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

// RefreshCycleCounter counts successful refresh fanouts for A6 (every 100).
type RefreshCycleCounter struct {
	n int
}

// OnSuccessfulRefresh increments and runs A6 every 100 cycles. Never returns an
// error that should block publishing — mismatches are logged only.
func (c *RefreshCycleCounter) OnSuccessfulRefresh(ctx context.Context) {
	c.n++
	if c.n%100 != 0 {
		return
	}
	if err := CheckAllTimeInvariant(ctx); err != nil {
		log.Printf("A6 all-time invariant check error (non-fatal): %+v", err)
	}
}

// CheckAllTimeInvariant runs the cheap A6 invariant (api/AGENTS.md "Audit"): one statement per ttype colo|region|country.
func CheckAllTimeInvariant(ctx context.Context) error {
	pool := db.GetSqlitePool()
	conn, err := pool.Take(ctx)
	if err != nil {
		return errors.Wrap(err, "A6 take conn")
	}
	defer pool.Put(conn)
	return checkAllTimeInvariantOnConn(conn)
}

func checkAllTimeInvariantOnConn(conn *sqlite.Conn) error {
	for _, dim := range []string{"colo", "region", "country"} {
		sql := `
SELECT (SELECT COALESCE(SUM(ip_count),0) FROM scores_all WHERE ttype='` + dim + `')
     - (SELECT COUNT(*) FROM claims WHERE ` + dim + ` IS NOT NULL);`
		var delta int64
		err := sqlitex.ExecuteTransient(conn, sql, &sqlitex.ExecOptions{
			ResultFunc: func(stmt *sqlite.Stmt) error {
				delta = stmt.ColumnInt64(0)
				return nil
			},
		})
		if err != nil {
			return errors.Wrapf(err, "A6 query %s", dim)
		}
		if delta != 0 {
			log.Printf("A6 INVARIANT VIOLATION ttype=%s delta=%d (scores_all SUM(ip_count) - claims COUNT)", dim, delta)
		}
	}
	return nil
}
