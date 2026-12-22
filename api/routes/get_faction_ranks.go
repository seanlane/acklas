package routes

import (
	"context"
	"net/http"
	"sort"

	"github.com/cockroachdb/errors"
	"github.com/gin-gonic/gin"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

// FactionRankRow is one of a faction's territory placements.
// Challenger / Margin are additive enrichments for the faction holdings tables:
// rank 1 → challenger is #2 and margin is count−#2; otherwise challenger is the
// holder (#1) and margin is count−#1 (negative when behind).
type FactionRankRow struct {
	TType            string  `json:"ttype"`
	Territory        string  `json:"territory"`
	Count            int64   `json:"count"`
	MaxTimeMs        float64 `json:"max_time_ms"`
	Rank             int64   `json:"rank"`
	TerritoryIPCount int64   `json:"territory_ip_count"`
	Challenger       string  `json:"challenger,omitempty"`
	Margin           *int64  `json:"margin,omitempty"`
}

// FactionRanksTotalsByType sums the faction's aggregate counts per dimension (pre-LIMIT).
type FactionRanksTotalsByType struct {
	Colo    int64 `json:"colo"`
	Region  int64 `json:"region"`
	Country int64 `json:"country"`
}

// FactionRanksResponse is GET /faction/ranks (compat: /user/ranks).
type FactionRanksResponse struct {
	Rows         []FactionRankRow         `json:"rows"`
	TotalsByType FactionRanksTotalsByType `json:"totals_by_type"`
	Truncated    bool                  `json:"truncated"`
}

var ttypeOrder = map[string]int{
	"country": 0,
	"region":  1,
	"colo":    2,
}

// GetFactionRanks serves edge-cacheable per-faction ranks from scores_*.
// Name is a query parameter because claim names may contain '/'.
func GetFactionRanks(c *gin.Context) {
	name := c.Query("name")
	timeParam := c.Query("time")

	if name == "" {
		writeAggregateBadRequest(c, "missing or invalid name")
		return
	}
	table, ok := scoresTableForTime(timeParam)
	if !ok {
		writeAggregateBadRequest(c, "invalid or missing time")
		return
	}

	resp, err := queryFactionRanks(c.Request.Context(), table, name)
	if err != nil {
		writeAggregateInternalError(c, err)
		return
	}
	writeAggregateJSON(c, http.StatusOK, resp)
}

func enrichFactionRankRow(r FactionRankRow, top1Name string, top1Count int64, top2Name string, top2Count int64, top2OK bool) FactionRankRow {
	if r.Rank == 1 {
		if top2OK {
			margin := r.Count - top2Count
			r.Challenger = top2Name
			r.Margin = &margin
		}
		return r
	}
	if top1Name != "" {
		margin := r.Count - top1Count
		r.Challenger = top1Name
		r.Margin = &margin
	}
	return r
}

func queryFactionRanks(ctx context.Context, table, name string) (FactionRanksResponse, error) {
	var resp FactionRanksResponse
	err := withAggregateReadSnapshot(ctx, func(conn *sqlite.Conn) error {
		totals := FactionRanksTotalsByType{}
		if err := sqlitex.ExecuteTransient(conn, factionRanksTotalsSQL(table), &sqlitex.ExecOptions{
			Args: []any{name},
			ResultFunc: func(stmt *sqlite.Stmt) error {
				switch stmt.ColumnText(0) {
				case "colo":
					totals.Colo = stmt.ColumnInt64(1)
				case "region":
					totals.Region = stmt.ColumnInt64(1)
				case "country":
					totals.Country = stmt.ColumnInt64(1)
				}
				return nil
			},
		}); err != nil {
			return errors.Wrap(err, "faction rank totals")
		}

		if aggregateBetweenQueries != nil {
			aggregateBetweenQueries()
		}

		type rawRow struct {
			TType            string
			Territory        string
			Count            int64
			MaxTimeMs        float64
			Rank             int64
			TerritoryIPCount int64
			Top1Name         string
			Top1Count        int64
			Top2Name         string
			Top2Count        int64
			Top2OK           bool
		}
		var all []rawRow
		if err := sqlitex.ExecuteTransient(conn, factionRanksSQL(table), &sqlitex.ExecOptions{
			Args: []any{name},
			ResultFunc: func(stmt *sqlite.Stmt) error {
				top2OK := !stmt.ColumnIsNull(8)
				all = append(all, rawRow{
					TType:            stmt.ColumnText(0),
					Territory:        stmt.ColumnText(1),
					Count:            stmt.ColumnInt64(2),
					MaxTimeMs:        stmt.ColumnFloat(3),
					Rank:             stmt.ColumnInt64(4),
					TerritoryIPCount: stmt.ColumnInt64(5),
					Top1Name:         stmt.ColumnText(6),
					Top1Count:        stmt.ColumnInt64(7),
					Top2Name:         stmt.ColumnText(8),
					Top2Count:        stmt.ColumnInt64(9),
					Top2OK:           top2OK,
				})
				return nil
			},
		}); err != nil {
			return errors.Wrap(err, "faction rank rows")
		}

		sort.SliceStable(all, func(i, j int) bool {
			oi, oj := ttypeOrder[all[i].TType], ttypeOrder[all[j].TType]
			if oi != oj {
				return oi < oj
			}
			if all[i].Rank != all[j].Rank {
				return all[i].Rank < all[j].Rank
			}
			return all[i].Territory < all[j].Territory
		})

		truncated := len(all) > aggregateRowLimit
		if len(all) > aggregateRowLimit {
			all = all[:aggregateRowLimit]
		}

		rows := make([]FactionRankRow, 0, len(all))
		for _, r := range all {
			row := FactionRankRow{
				TType:            r.TType,
				Territory:        r.Territory,
				Count:            r.Count,
				MaxTimeMs:        r.MaxTimeMs,
				Rank:             r.Rank,
				TerritoryIPCount: r.TerritoryIPCount,
			}
			rows = append(rows, enrichFactionRankRow(row, r.Top1Name, r.Top1Count, r.Top2Name, r.Top2Count, r.Top2OK))
		}

		resp = FactionRanksResponse{
			Rows:         rows,
			TotalsByType: totals,
			Truncated:    truncated,
		}
		return nil
	})
	return resp, err
}

// ExplainFactionRanksPlan returns EXPLAIN QUERY PLAN for production factionRanksSQL.
func ExplainFactionRanksPlan(conn *sqlite.Conn, table string) (string, error) {
	return explainPlan(conn, factionRanksSQL(table), []any{"alice"})
}

// ExplainFactionRanksTotalsPlan returns EXPLAIN QUERY PLAN for production factionRanksTotalsSQL.
func ExplainFactionRanksTotalsPlan(conn *sqlite.Conn, table string) (string, error) {
	return explainPlan(conn, factionRanksTotalsSQL(table), []any{"alice"})
}
