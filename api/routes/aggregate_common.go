package routes

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"strings"

	"github.com/cockroachdb/errors"
	"github.com/gin-gonic/gin"
	"sean.lane.sh/api/db"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

const aggregateInternalErrorMsg = "internal error"

const aggregateRowLimit = 500

const (
	cacheSuccess = "public, max-age=30, stale-while-revalidate=60"
	cacheNoStore = "no-store"
	corsOrigin   = "*"
)

// Frontend time query → scores_* table (allowlisted; never interpolate untrusted identifiers).
var timeToScoresTable = map[string]string{
	"hourly":   "scores_hour",
	"daily":    "scores_day",
	"weekly":   "scores_week",
	"monthly":  "scores_month",
	"all-time": "scores_all",
}

var validTTypes = map[string]bool{
	"colo":    true,
	"region":  true,
	"country": true,
}

func scoresTableForTime(timeParam string) (string, bool) {
	table, ok := timeToScoresTable[timeParam]
	return table, ok
}

func setAggregateCORS(c *gin.Context) {
	c.Header("Access-Control-Allow-Origin", corsOrigin)
}

func writeAggregateJSON(c *gin.Context, status int, body any) {
	setAggregateCORS(c)
	if status >= 200 && status < 300 {
		c.Header("Cache-Control", cacheSuccess)
	} else {
		c.Header("Cache-Control", cacheNoStore)
	}
	c.JSON(status, body)
}

func writeAggregateError(c *gin.Context, status int, msg string) {
	writeAggregateJSON(c, status, gin.H{"error": msg})
}

func writeAggregateBadRequest(c *gin.Context, msg string) {
	writeAggregateError(c, http.StatusBadRequest, msg)
}

// writeAggregateInternalError logs the full error server-side and returns an opaque 500 body.
func writeAggregateInternalError(c *gin.Context, err error) {
	log.Printf("aggregate query failed: %+v", err)
	writeAggregateError(c, http.StatusInternalServerError, aggregateInternalErrorMsg)
}

// withAggregateReadSnapshot takes one query_only pool conn, opens a DEFERRED read
// transaction (A6a / N3), runs fn, then ROLLBACKs. Both totals and rows see one
// snapshot; no write locks; pool stays query_only (W11).
func withAggregateReadSnapshot(ctx context.Context, fn func(conn *sqlite.Conn) error) error {
	pool := db.GetSqlitePool()
	conn, err := pool.Take(ctx)
	if err != nil {
		return errors.Wrap(err, "take sqlite conn")
	}
	defer pool.Put(conn)

	if err := sqlitex.ExecuteTransient(conn, `BEGIN DEFERRED;`, nil); err != nil {
		return errors.Wrap(err, "begin deferred aggregate read tx")
	}
	defer func() {
		_ = sqlitex.ExecuteTransient(conn, `ROLLBACK;`, nil)
	}()

	return fn(conn)
}

// aggregateBetweenQueries is a test hook invoked after totals and before rows so
// an interleaved writer can mutate mid-request (N3 snapshot proof).
var aggregateBetweenQueries func()

// explainPlan runs EXPLAIN QUERY PLAN and joins the detail column (col 3).
func explainPlan(conn *sqlite.Conn, sql string, args []any) (string, error) {
	var details []string
	err := sqlitex.ExecuteTransient(conn, "EXPLAIN QUERY PLAN "+sql, &sqlitex.ExecOptions{
		Args: args,
		ResultFunc: func(stmt *sqlite.Stmt) error {
			details = append(details, stmt.ColumnText(3))
			return nil
		},
	})
	if err != nil {
		return "", err
	}
	return strings.Join(details, "\n"), nil
}

func factionRanksSQL(table string) string {
	// Rank matches ROW_NUMBER ORDER BY ip_count DESC, latest_ms DESC, name ASC.
	// Top-1 / top-2 + territory sum ride the same scores_*_rank index seeks (additive
	// challenger/margin enrichment for the user page).
	return fmt.Sprintf(`
SELECT u.ttype, u.territory, u.ip_count, u.latest_ms,
       1
       + (SELECT COUNT(*) FROM %[1]s s
          WHERE s.ttype = u.ttype AND s.territory = u.territory
            AND s.ip_count > u.ip_count)
       + (SELECT COUNT(*) FROM %[1]s s
          WHERE s.ttype = u.ttype AND s.territory = u.territory
            AND s.ip_count = u.ip_count
            AND (s.latest_ms > u.latest_ms
                 OR (s.latest_ms = u.latest_ms AND s.name < u.name))) AS rank,
       (SELECT COALESCE(SUM(t.ip_count), 0) FROM %[1]s t
          WHERE t.ttype = u.ttype AND t.territory = u.territory) AS territory_ip_count,
       (SELECT t.name FROM %[1]s t
          WHERE t.ttype = u.ttype AND t.territory = u.territory
          ORDER BY t.ip_count DESC, t.latest_ms DESC, t.name ASC LIMIT 1) AS top1_name,
       (SELECT t.ip_count FROM %[1]s t
          WHERE t.ttype = u.ttype AND t.territory = u.territory
          ORDER BY t.ip_count DESC, t.latest_ms DESC, t.name ASC LIMIT 1) AS top1_count,
       (SELECT t.name FROM %[1]s t
          WHERE t.ttype = u.ttype AND t.territory = u.territory
          ORDER BY t.ip_count DESC, t.latest_ms DESC, t.name ASC LIMIT 1 OFFSET 1) AS top2_name,
       (SELECT t.ip_count FROM %[1]s t
          WHERE t.ttype = u.ttype AND t.territory = u.territory
          ORDER BY t.ip_count DESC, t.latest_ms DESC, t.name ASC LIMIT 1 OFFSET 1) AS top2_count
FROM %[1]s u
WHERE u.name = ?;`, table)
}

func factionRanksTotalsSQL(table string) string {
	return fmt.Sprintf(`
SELECT ttype, COALESCE(SUM(ip_count), 0)
FROM %s
WHERE name = ?
GROUP BY ttype;`, table)
}

func territoryRowsSQL(table string) string {
	return fmt.Sprintf(`
SELECT name, ip_count, latest_ms
FROM %s
WHERE ttype = ? AND territory = ?
ORDER BY ip_count DESC, latest_ms DESC, name ASC
LIMIT ?;`, table)
}

func territoryTotalsSQL(table string) string {
	return fmt.Sprintf(`
SELECT COALESCE(SUM(ip_count), 0), COUNT(*)
FROM %s
WHERE ttype = ? AND territory = ?;`, table)
}
