package claims

import (
	"context"
	"time"

	"github.com/cockroachdb/errors"
	"sean.lane.sh/api/db"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

// GetRecentClaims returns the latest 100 applied claims in the last 24h from
// claim_log. JSON keys stay Claim-shaped; asn/metro/city are empty. IPs are
// MaskIP'd to match the snapshot privacy contract (api/AGENTS.md).
func GetRecentClaims() ([]Claim, error) {
	pool := db.GetSqlitePool()
	conn, err := pool.Take(context.Background())
	if err != nil {
		return nil, errors.Wrap(err, "take sqlite conn")
	}
	defer pool.Put(conn)

	cutoffMs := float64(time.Now().UnixMilli() - 86_400_000)
	var out []Claim
	err = sqlitex.ExecuteTransient(conn, `
SELECT ip, name, IFNULL(colo, ''), IFNULL(country, ''), IFNULL(region, ''), time_ms
FROM claim_log
WHERE time_ms > ?
ORDER BY time_ms DESC, id DESC
LIMIT 100;`, &sqlitex.ExecOptions{
		Args: []any{cutoffMs},
		ResultFunc: func(stmt *sqlite.Stmt) error {
			out = append(out, Claim{
				Ip:      MaskIP(stmt.ColumnText(0)),
				Name:    stmt.ColumnText(1),
				Asn:     0,
				Colo:    stmt.ColumnText(2),
				Country: stmt.ColumnText(3),
				Region:  stmt.ColumnText(4),
				Metro:   "",
				City:    "",
				TimeMs:  stmt.ColumnFloat(5),
			})
			return nil
		},
	})
	if err != nil {
		return nil, errors.Wrap(err, "get recent claims")
	}
	if out == nil {
		out = []Claim{}
	}
	return out, nil
}
