package scores

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"github.com/cockroachdb/errors"
	"sean.lane.sh/api/claims"
	"sean.lane.sh/api/db"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

type refreshSource struct {
	label     claims.TimeLabel
	table     string
	rankIndex string
}

var refreshSources = []refreshSource{
	{claims.HOUR_LABEL, "scores_hour", "scores_hour_rank"},
	{claims.DAY_LABEL, "scores_day", "scores_day_rank"},
	{claims.WEEK_LABEL, "scores_week", "scores_week_rank"},
	{claims.MONTH_LABEL, "scores_month", "scores_month_rank"},
	{claims.ALL_TIME_LABEL, "scores_all", "scores_all_rank"},
}

type territoryWinner struct {
	TType     string
	Territory string
	Name      string
	IPCount   int64
	LatestMs  float64
}

// WindowTerritoryWinner is top-1 holder for one scoring window × territory (drives snapshot flips).
type WindowTerritoryWinner struct {
	Window    string
	Ttype     string
	Territory string
	Name      string
}

// windowWinners maps one scores_* walk to flip rows. Atlas is not a physical ttype.
func windowWinners(label claims.TimeLabel, winners []territoryWinner) []WindowTerritoryWinner {
	out := make([]WindowTerritoryWinner, 0, len(winners))
	for _, w := range winners {
		out = append(out, WindowTerritoryWinner{
			Window:    string(label),
			Ttype:     w.TType,
			Territory: w.Territory,
			Name:      w.Name,
		})
	}
	return out
}

// ListTerritoryWinners walks all scores_* tables for flip detection (publish path).
func ListTerritoryWinners(ctx context.Context) ([]WindowTerritoryWinner, error) {
	pool := db.GetSqlitePool()
	conn, err := pool.Take(ctx)
	if err != nil {
		return nil, errors.Wrap(err, "take sqlite conn for winners")
	}
	defer pool.Put(conn)
	return ListTerritoryWinnersOnConn(conn)
}

// ListTerritoryWinnersOnConn walks scores_* on an existing conn (publish tx).
func ListTerritoryWinnersOnConn(conn *sqlite.Conn) ([]WindowTerritoryWinner, error) {
	var out []WindowTerritoryWinner
	for _, src := range refreshSources {
		winners, err := walkTerritoryWinners(conn, src.table)
		if err != nil {
			return nil, errors.Wrapf(err, "walk %s", src.table)
		}
		out = append(out, windowWinners(src.label, winners)...)
	}
	return out, nil
}

// RefreshIncremental builds claims.ScoreData from scores_* via loose-index-scan.
func RefreshIncremental(ctx context.Context) (claims.ScoreData, error) {
	data, _, err := RefreshIncrementalWithWinners(ctx)
	return data, err
}

// RefreshIncrementalWithWinners is RefreshIncremental plus the physical
// walkTerritoryWinners rows, mapped to WindowTerritoryWinner. Atlas rollup
// rows are ScoreData only and are not included.
func RefreshIncrementalWithWinners(ctx context.Context) (claims.ScoreData, []WindowTerritoryWinner, error) {
	pool := db.GetSqlitePool()
	conn, err := pool.Take(ctx)
	if err != nil {
		return nil, nil, errors.Wrap(err, "take sqlite conn for refresh")
	}
	defer pool.Put(conn)
	return refreshIncrementalWithWinnersOnConn(conn)
}

// refreshBetweenWalks is a test hook invoked before each walk after the first
// (so an interleaved writer can mutate later windows mid-refresh).
var refreshBetweenWalks func(next refreshSource)

// refreshWalkInjectErr is a test hook; if non-nil and returns err for a table, that walk aborts.
var refreshWalkInjectErr func(table string) error

func refreshIncrementalOnConn(conn *sqlite.Conn) (claims.ScoreData, error) {
	data, _, err := refreshIncrementalWithWinnersOnConn(conn)
	return data, err
}

func refreshIncrementalWithWinnersOnConn(conn *sqlite.Conn) (claims.ScoreData, []WindowTerritoryWinner, error) {
	// One deferred read tx so all five window walks see a single snapshot (A6a).
	if err := sqlitex.ExecuteTransient(conn, `BEGIN DEFERRED;`, nil); err != nil {
		return nil, nil, errors.Wrap(err, "begin deferred refresh read tx")
	}
	defer func() {
		_ = sqlitex.ExecuteTransient(conn, `ROLLBACK;`, nil)
	}()

	out := emptyScoreDataAllWindows()
	var flips []WindowTerritoryWinner
	for i, src := range refreshSources {
		if i > 0 && refreshBetweenWalks != nil {
			refreshBetweenWalks(src)
		}
		if refreshWalkInjectErr != nil {
			if err := refreshWalkInjectErr(src.table); err != nil {
				return nil, nil, err
			}
		}
		winners, err := walkTerritoryWinners(conn, src.table)
		if err != nil {
			return nil, nil, errors.Wrapf(err, "walk %s", src.table)
		}
		flips = append(flips, windowWinners(src.label, winners)...)
		byGeo := rollupWinners(winners)
		for _, geo := range claims.TERRITORY_LABELS {
			out[src.label][geo] = byGeo[string(geo)]
			if out[src.label][geo] == nil {
				out[src.label][geo] = []claims.Score{}
			}
		}
	}
	if flips == nil {
		flips = []WindowTerritoryWinner{}
	}
	return out, flips, nil
}

func emptyScoreDataAllWindows() claims.ScoreData {
	data := make(claims.ScoreData)
	for _, src := range refreshSources {
		data[src.label] = make(map[claims.TerritoryLabel][]claims.Score)
		for _, geo := range claims.TERRITORY_LABELS {
			data[src.label][geo] = []claims.Score{}
		}
	}
	return data
}

// looseIndexScanSQL walks distinct (ttype, territory) via recursive CTE over the rank index,
// returning each territory's top-1 row (ip_count DESC, latest_ms DESC, name ASC).
//
// SQLite forbids ORDER BY/LIMIT on the recursive CTE's initial SELECT, so we seed via a
// nested subquery CTE first (loose-index-scan idiom).
func looseIndexScanSQL(table string) string {
	pred := `s.ttype > w.ttype OR (s.ttype = w.ttype AND s.territory > w.territory)`
	ord := `s.ttype, s.territory, s.ip_count DESC, s.latest_ms DESC, s.name`
	col := func(c string) string {
		return fmt.Sprintf(`(SELECT s.%s FROM %s AS s WHERE %s ORDER BY %s LIMIT 1)`, c, table, pred, ord)
	}
	return fmt.Sprintf(`
WITH RECURSIVE
seed(ttype, territory, name, ip_count, latest_ms) AS (
  SELECT ttype, territory, name, ip_count, latest_ms FROM (
    SELECT ttype, territory, name, ip_count, latest_ms
    FROM %s
    ORDER BY ttype, territory, ip_count DESC, latest_ms DESC, name
    LIMIT 1
  )
),
walk(ttype, territory, name, ip_count, latest_ms) AS (
  SELECT * FROM seed
  UNION ALL
  SELECT %s, %s, %s, %s, %s
  FROM walk AS w
  WHERE %s IS NOT NULL
)
SELECT ttype, territory, name, ip_count, latest_ms
FROM walk
WHERE ttype IS NOT NULL;`,
		table,
		col("ttype"), col("territory"), col("name"), col("ip_count"), col("latest_ms"),
		col("ttype"),
	)
}

func walkTerritoryWinners(conn *sqlite.Conn, table string) ([]territoryWinner, error) {
	sql := looseIndexScanSQL(table)
	var out []territoryWinner
	err := sqlitex.ExecuteTransient(conn, sql, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			out = append(out, territoryWinner{
				TType:     stmt.ColumnText(0),
				Territory: stmt.ColumnText(1),
				Name:      stmt.ColumnText(2),
				IPCount:   stmt.ColumnInt64(3),
				LatestMs:  stmt.ColumnFloat(4),
			})
			return nil
		},
	})
	if err != nil {
		return nil, errors.Wrap(err, "loose index scan")
	}
	return out, nil
}

// rollupWinners groups territory winners by (ttype, name) per R1a.
func rollupWinners(winners []territoryWinner) map[string][]claims.Score {
	type key struct{ ttype, name string }
	type agg struct {
		territories []string
		ipCount     int64
		latest      float64
		score       int64
	}
	m := map[key]*agg{}
	accumulate := func(ttype, name, territory string, ipCount int64, latestMs float64) {
		k := key{ttype, name}
		a := m[k]
		if a == nil {
			a = &agg{}
			m[k] = a
		}
		a.territories = append(a.territories, territory)
		a.ipCount += ipCount
		if latestMs > a.latest {
			a.latest = latestMs
		}
		a.score++
	}
	for _, w := range winners {
		accumulate(w.TType, w.Name, w.Territory, w.IPCount, w.LatestMs)
		if claims.AtlasIncludes(w.TType, w.Territory) {
			accumulate("atlas", w.Name, w.Territory, w.IPCount, w.LatestMs)
		}
	}

	out := map[string][]claims.Score{}
	for k, a := range m {
		sort.Strings(a.territories)
		out[k.ttype] = append(out[k.ttype], claims.Score{
			Name:        k.name,
			Territories: strings.Join(a.territories, ","),
			IpCount:     a.ipCount,
			Latest:      a.latest,
			Score:       a.score,
		})
	}
	for geo, rows := range out {
		sort.Slice(rows, func(i, j int) bool {
			a, b := rows[i], rows[j]
			if a.Score != b.Score {
				return a.Score > b.Score
			}
			if a.IpCount != b.IpCount {
				return a.IpCount > b.IpCount
			}
			if a.Latest != b.Latest {
				return a.Latest > b.Latest
			}
			return a.Name < b.Name
		})
		out[geo] = rows
	}
	return out
}

// ExplainLooseIndexScan returns EXPLAIN QUERY PLAN text for the walk CTE (T10).
func ExplainLooseIndexScan(conn *sqlite.Conn, table string) (string, error) {
	sql := "EXPLAIN QUERY PLAN " + looseIndexScanSQL(table)
	var b strings.Builder
	err := sqlitex.ExecuteTransient(conn, sql, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			// SQLite EXPLAIN QUERY PLAN columns: id, parent, notused, detail
			fmt.Fprintf(&b, "%s\n", stmt.ColumnText(3))
			return nil
		},
	})
	if err != nil {
		return "", errors.Wrap(err, "explain loose index scan")
	}
	return b.String(), nil
}
