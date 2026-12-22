// Package reference provides canonical SQLite fullscan recomputation of derived
// score tables from claims (api/AGENTS.md "Audit"). Imported by audit and engine tests;
// must not import api/audit or depend on Engine.
package reference

import (
	"fmt"

	"github.com/cockroachdb/errors"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

// Territory dimensions for all-time scores_all.
var AllTimeDimensions = []string{"colo", "region", "country"}

// ScoresAllRow is one canonical scores_all aggregate row.
type ScoresAllRow struct {
	Name      string
	TType     string
	Territory string
	IPCount   int64
	LatestMs  float64
}

// ScoresAll recomputes scores_all from claims for colo|region|country (non-NULL
// only). Results are sorted deterministically by (ttype, territory, name) so
// comparisons never depend on map iteration or SQLite row order.
//
// conn may be inside a caller-owned deferred read transaction (A2a snapshot).
// This function does not BEGIN/COMMIT and does not mutate the database.
func ScoresAll(conn *sqlite.Conn) ([]ScoresAllRow, error) {
	if conn == nil {
		return nil, errors.New("nil sqlite conn")
	}

	var out []ScoresAllRow
	for _, dim := range AllTimeDimensions {
		rows, err := scoresAllForDim(conn, dim)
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

func scoresAllForDim(conn *sqlite.Conn, dim string) ([]ScoresAllRow, error) {
	switch dim {
	case "colo", "region", "country":
	default:
		return nil, errors.Newf("invalid dimension %q", dim)
	}

	// Column identifiers are from a fixed allowlist — never user input.
	sql := fmt.Sprintf(`
SELECT name, '%[1]s' AS ttype, %[1]s AS territory, COUNT(1) AS ip_count, MAX(time_ms) AS latest_ms
FROM claims
WHERE %[1]s IS NOT NULL
GROUP BY name, %[1]s`, dim)

	var rows []ScoresAllRow
	err := sqlitex.ExecuteTransient(conn, sql, &sqlitex.ExecOptions{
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
		return nil, errors.Wrapf(err, "reference scores_all for %s", dim)
	}
	return rows, nil
}
