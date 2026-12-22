package reference

import (
	"fmt"
	"sort"

	"github.com/cockroachdb/errors"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

// Window / bucket sizes — keep in sync with db.migrateToV3 / scores.
const (
	WindowHourMs  = 3_600_000
	WindowDayMs   = 86_400_000
	WindowWeekMs  = 7 * 86_400_000
	WindowMonthMs = 30 * 86_400_000

	BucketMinuteS = 60_000
	BucketHourS   = 3_600_000
	BucketDayS    = 86_400_000
)

// WindowSpec describes one scoring window for reference recompute.
type WindowSpec struct {
	Name        string
	ScoresTable string
	WMs         int64
	BucketS     int64
}

// Windows is hour→day→week→month (audit order need not match S2).
var Windows = []WindowSpec{
	{Name: "hour", ScoresTable: "scores_hour", WMs: WindowHourMs, BucketS: BucketMinuteS},
	{Name: "day", ScoresTable: "scores_day", WMs: WindowDayMs, BucketS: BucketHourS},
	{Name: "week", ScoresTable: "scores_week", WMs: WindowWeekMs, BucketS: BucketDayS},
	{Name: "month", ScoresTable: "scores_month", WMs: WindowMonthMs, BucketS: BucketDayS},
}

// TierSpec is a bucket_* table and its deletion watermark window name.
type TierSpec struct {
	Table string
	S     int64
	DelWM string // hour|day|month
}

// Tiers lists bucket tables with deletion watermark keys.
var Tiers = []TierSpec{
	{Table: "bucket_minute", S: BucketMinuteS, DelWM: "hour"},
	{Table: "bucket_hour", S: BucketHourS, DelWM: "day"},
	{Table: "bucket_day", S: BucketDayS, DelWM: "month"},
}

// Watermarks maps window_name → watermark.
type Watermarks map[string]int64

// LoadWatermarks reads sweep_state (must run inside caller's snapshot tx).
func LoadWatermarks(conn *sqlite.Conn) (Watermarks, error) {
	out := Watermarks{}
	err := sqlitex.ExecuteTransient(conn, `
SELECT window_name, watermark FROM sweep_state;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			out[stmt.ColumnText(0)] = stmt.ColumnInt64(1)
			return nil
		},
	})
	if err != nil {
		return nil, errors.Wrap(err, "load sweep_state")
	}
	for _, w := range Windows {
		if _, ok := out[w.Name]; !ok {
			return nil, errors.Newf("missing sweep_state for %s", w.Name)
		}
	}
	return out, nil
}

// BoundaryMs is (watermark+1)*S_W — membership time_ms >= BoundaryMs.
func BoundaryMs(wm, s int64) float64 {
	return float64((wm + 1) * s)
}

// ScoresWindow recomputes scores_<W> from claims with time_ms >= boundary (api/AGENTS.md "Window membership").
func ScoresWindow(conn *sqlite.Conn, w WindowSpec, wm int64) ([]ScoresAllRow, error) {
	boundary := BoundaryMs(wm, w.BucketS)
	var out []ScoresAllRow
	for _, dim := range AllTimeDimensions {
		rows, err := scoresWindowForDim(conn, dim, boundary)
		if err != nil {
			return nil, err
		}
		out = append(out, rows...)
	}
	sortScores(out)
	if out == nil {
		out = []ScoresAllRow{}
	}
	return out, nil
}

func scoresWindowForDim(conn *sqlite.Conn, dim string, boundary float64) ([]ScoresAllRow, error) {
	sql := fmt.Sprintf(`
SELECT name, '%[1]s' AS ttype, %[1]s AS territory, COUNT(1) AS ip_count, MAX(time_ms) AS latest_ms
FROM claims
WHERE %[1]s IS NOT NULL
  AND time_ms >= ?
GROUP BY name, %[1]s`, dim)
	var rows []ScoresAllRow
	err := sqlitex.ExecuteTransient(conn, sql, &sqlitex.ExecOptions{
		Args: []any{boundary},
		ResultFunc: func(stmt *sqlite.Stmt) error {
			rows = append(rows, ScoresAllRow{
				Name:      stmt.ColumnText(0),
				TType:     stmt.ColumnText(1),
				Territory: stmt.ColumnText(2),
				IPCount:   stmt.ColumnInt64(3),
				LatestMs:  stmt.ColumnFloat(4),
			})
			return nil
		},
	})
	if err != nil {
		return nil, errors.Wrapf(err, "reference scores window/%s", dim)
	}
	return rows, nil
}

// BucketRow is one canonical bucket_* aggregate row.
type BucketRow struct {
	Name      string
	TType     string
	Territory string
	Bucket    int64
	IPCount   int64
	MaxMs     float64
}

// Buckets recomputes a tier table for rows with bucket > deletion watermark.
func Buckets(conn *sqlite.Conn, tier TierSpec, delWM int64) ([]BucketRow, error) {
	var out []BucketRow
	for _, dim := range AllTimeDimensions {
		rows, err := bucketsForDim(conn, dim, tier.S, delWM)
		if err != nil {
			return nil, err
		}
		out = append(out, rows...)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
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
	if out == nil {
		out = []BucketRow{}
	}
	return out, nil
}

func bucketsForDim(conn *sqlite.Conn, dim string, s, delWM int64) ([]BucketRow, error) {
	sql := fmt.Sprintf(`
SELECT name, '%[1]s' AS ttype, %[1]s AS territory,
       CAST(time_ms / %[2]d AS INTEGER) AS bucket,
       COUNT(1) AS ip_count, MAX(time_ms) AS max_ms
FROM claims
WHERE %[1]s IS NOT NULL
  AND CAST(time_ms / %[2]d AS INTEGER) > %[3]d
GROUP BY name, %[1]s, CAST(time_ms / %[2]d AS INTEGER)`, dim, s, delWM)
	var rows []BucketRow
	err := sqlitex.ExecuteTransient(conn, sql, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			rows = append(rows, BucketRow{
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
	if err != nil {
		return nil, errors.Wrapf(err, "reference buckets/%s", dim)
	}
	return rows, nil
}

func sortScores(out []ScoresAllRow) {
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.TType != b.TType {
			return a.TType < b.TType
		}
		if a.Territory != b.Territory {
			return a.Territory < b.Territory
		}
		return a.Name < b.Name
	})
}
