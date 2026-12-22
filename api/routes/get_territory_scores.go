package routes

import (
	"context"
	"net/http"

	"github.com/cockroachdb/errors"
	"github.com/gin-gonic/gin"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

// TerritoryScoreRow is one ranked competitor in a territory aggregate response.
type TerritoryScoreRow struct {
	Name      string  `json:"name"`
	Count     int64   `json:"count"`
	MaxTimeMs float64 `json:"max_time_ms"`
	Rank      int64   `json:"rank"`
}

// TerritoryScoresResponse is GET /territory/:ttype/:id/scores.
type TerritoryScoresResponse struct {
	Rows         []TerritoryScoreRow `json:"rows"`
	TotalIPCount int64               `json:"total_ip_count"`
	Truncated    bool                `json:"truncated"`
}

// GetTerritoryScores serves edge-cacheable territory leaderboards from scores_*.
func GetTerritoryScores(c *gin.Context) {
	ttype := c.Param("ttype")
	territory := c.Param("id")
	timeParam := c.Query("time")

	if !validTTypes[ttype] {
		writeAggregateBadRequest(c, "invalid ttype")
		return
	}
	if territory == "" {
		writeAggregateBadRequest(c, "missing territory id")
		return
	}
	table, ok := scoresTableForTime(timeParam)
	if !ok {
		writeAggregateBadRequest(c, "invalid or missing time")
		return
	}

	resp, err := queryTerritoryScores(c.Request.Context(), table, ttype, territory)
	if err != nil {
		writeAggregateInternalError(c, err)
		return
	}
	writeAggregateJSON(c, http.StatusOK, resp)
}

func queryTerritoryScores(ctx context.Context, table, ttype, territory string) (TerritoryScoresResponse, error) {
	var resp TerritoryScoresResponse
	err := withAggregateReadSnapshot(ctx, func(conn *sqlite.Conn) error {
		var totalIP int64
		var totalRows int64
		// Totals across all matching rows before LIMIT (bead C3).
		if err := sqlitex.ExecuteTransient(conn, territoryTotalsSQL(table), &sqlitex.ExecOptions{
			Args: []any{ttype, territory},
			ResultFunc: func(stmt *sqlite.Stmt) error {
				totalIP = stmt.ColumnInt64(0)
				totalRows = stmt.ColumnInt64(1)
				return nil
			},
		}); err != nil {
			return errors.Wrap(err, "territory score totals")
		}

		if aggregateBetweenQueries != nil {
			aggregateBetweenQueries()
		}

		rows := make([]TerritoryScoreRow, 0)
		if err := sqlitex.ExecuteTransient(conn, territoryRowsSQL(table), &sqlitex.ExecOptions{
			Args: []any{ttype, territory, int64(aggregateRowLimit)},
			ResultFunc: func(stmt *sqlite.Stmt) error {
				rows = append(rows, TerritoryScoreRow{
					Name:      stmt.ColumnText(0),
					Count:     stmt.ColumnInt64(1),
					MaxTimeMs: stmt.ColumnFloat(2),
					Rank:      int64(len(rows) + 1), // 1-based ordinal; SQL has no rank column
				})
				return nil
			},
		}); err != nil {
			return errors.Wrap(err, "territory score rows")
		}

		resp = TerritoryScoresResponse{
			Rows:         rows,
			TotalIPCount: totalIP,
			Truncated:    totalRows > int64(aggregateRowLimit),
		}
		return nil
	})
	return resp, err
}

// ExplainTerritoryScoresPlan returns EXPLAIN QUERY PLAN for production territoryRowsSQL.
func ExplainTerritoryScoresPlan(conn *sqlite.Conn, table string) (string, error) {
	return explainPlan(conn, territoryRowsSQL(table), []any{"colo", "SLC", int64(aggregateRowLimit)})
}

// ExplainTerritoryScoresTotalsPlan returns EXPLAIN QUERY PLAN for production territoryTotalsSQL.
func ExplainTerritoryScoresTotalsPlan(conn *sqlite.Conn, table string) (string, error) {
	return explainPlan(conn, territoryTotalsSQL(table), []any{"colo", "SLC"})
}
