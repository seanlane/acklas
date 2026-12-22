// Package events stores durable chart feed flips/reroutes (snapshot schema v2).
package events

import (
	"context"

	"github.com/cockroachdb/errors"
	"sean.lane.sh/api/claims"
	"sean.lane.sh/api/db"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

const (
	kindFlip    = "flip"
	kindReroute = "reroute"
	eventCap    = 100
	eventTTLMs  = 86_400_000
	// rerouteFlipSlackMs: flips within this of a reroute claim time are the same move
	// (flip time_ms is publish tick; reroute time_ms is claim time).
	rerouteFlipSlackMs = 60_000
)

// Event is one snapshot events[] row.
type Event struct {
	Kind     string  `json:"kind"`
	TimeMs   float64 `json:"time_ms"`
	Window   string  `json:"window,omitempty"`
	Ttype    string  `json:"ttype,omitempty"`
	ID       string  `json:"id,omitempty"`
	From     string  `json:"from,omitempty"`
	To       string  `json:"to,omitempty"`
	Name     string  `json:"name,omitempty"`
	IP       string  `json:"ip,omitempty"`
	FromColo string  `json:"from_colo,omitempty"`
	ToColo   string  `json:"to_colo,omitempty"`
	Country  string  `json:"country,omitempty"`
	Region   string  `json:"region,omitempty"`
	Colo     string  `json:"colo,omitempty"`
}

// TerritoryWinner is top-1 for one (window, ttype, territory).
type TerritoryWinner struct {
	Window    string
	Ttype     string
	Territory string
	Name      string
}

// InsertReroute records a same-IP colo move inside the caller's apply transaction.
func InsertReroute(conn *sqlite.Conn, timeMs float64, ip, name, fromColo, toColo, country, region string) error {
	if fromColo == "" || toColo == "" || fromColo == toColo {
		return nil
	}
	err := sqlitex.ExecuteTransient(conn, `
INSERT INTO chart_events (
  kind, time_ms, ip, name, from_colo, to_colo, country, region, colo
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`, &sqlitex.ExecOptions{
		Args: []any{kindReroute, timeMs, ip, name, fromColo, toColo, nullIfEmpty(country), nullIfEmpty(region), toColo},
	})
	return errors.Wrap(err, "insert reroute event")
}

func nullIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// RecordFlips diffs winners against holder_snapshot, inserts flip rows, upserts snapshot.
// Seed (no prior row) does not emit. from==to skipped.
func RecordFlips(conn *sqlite.Conn, nowMs int64, winners []TerritoryWinner) error {
	prev, err := loadHolderSnapshot(conn)
	if err != nil {
		return err
	}
	seen := map[string]struct{}{}
	for _, w := range winners {
		if w.Window == "" || w.Ttype == "" || w.Territory == "" || w.Name == "" {
			continue
		}
		key := w.Window + "\x00" + w.Ttype + "\x00" + w.Territory
		seen[key] = struct{}{}
		old, ok := prev[key]
		if !ok {
			// Seed — no emit.
			if err := upsertHolder(conn, w); err != nil {
				return err
			}
			continue
		}
		if old == w.Name {
			continue
		}
		if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO chart_events (kind, time_ms, window, ttype, territory, from_name, to_name)
VALUES (?, ?, ?, ?, ?, ?, ?);`, &sqlitex.ExecOptions{
			Args: []any{kindFlip, float64(nowMs), w.Window, w.Ttype, w.Territory, old, w.Name},
		}); err != nil {
			return errors.Wrap(err, "insert flip event")
		}
		if err := upsertHolder(conn, w); err != nil {
			return err
		}
	}
	return nil
}

func upsertHolder(conn *sqlite.Conn, w TerritoryWinner) error {
	err := sqlitex.ExecuteTransient(conn, `
INSERT INTO holder_snapshot (window, ttype, territory, name) VALUES (?, ?, ?, ?)
ON CONFLICT(window, ttype, territory) DO UPDATE SET name=excluded.name;`, &sqlitex.ExecOptions{
		Args: []any{w.Window, w.Ttype, w.Territory, w.Name},
	})
	return errors.Wrap(err, "upsert holder_snapshot")
}

func loadHolderSnapshot(conn *sqlite.Conn) (map[string]string, error) {
	out := map[string]string{}
	err := sqlitex.ExecuteTransient(conn, `
SELECT window, ttype, territory, name FROM holder_snapshot;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			key := stmt.ColumnText(0) + "\x00" + stmt.ColumnText(1) + "\x00" + stmt.ColumnText(2)
			out[key] = stmt.ColumnText(3)
			return nil
		},
	})
	if err != nil {
		return nil, errors.Wrap(err, "load holder_snapshot")
	}
	return out, nil
}

// PruneAndLoad returns newest eventCap events within 24h; prunes older rows first.
func PruneAndLoad(ctx context.Context, nowMs int64) ([]Event, error) {
	pool := db.GetSqlitePool()
	conn, err := pool.Take(ctx)
	if err != nil {
		return nil, errors.Wrap(err, "take sqlite conn")
	}
	defer pool.Put(conn)
	return PruneAndLoadOnConn(conn, nowMs)
}

// PruneAndLoadOnConn prunes and loads on an existing conn (publish tx).
func PruneAndLoadOnConn(conn *sqlite.Conn, nowMs int64) ([]Event, error) {
	cutoff := float64(nowMs - eventTTLMs)
	if err := sqlitex.ExecuteTransient(conn, `
DELETE FROM chart_events WHERE time_ms <= ?;`, &sqlitex.ExecOptions{Args: []any{cutoff}}); err != nil {
		return nil, errors.Wrap(err, "prune chart_events")
	}
	var out []Event
	err := sqlitex.ExecuteTransient(conn, `
SELECT kind, time_ms,
  IFNULL(window,''), IFNULL(ttype,''), IFNULL(territory,''),
  IFNULL(from_name,''), IFNULL(to_name,''),
  IFNULL(ip,''), IFNULL(name,''), IFNULL(from_colo,''), IFNULL(to_colo,''),
  IFNULL(country,''), IFNULL(region,''), IFNULL(colo,'')
FROM chart_events
WHERE time_ms > ?
ORDER BY time_ms DESC, id DESC
LIMIT ?;`, &sqlitex.ExecOptions{
		Args: []any{cutoff, eventCap},
		ResultFunc: func(stmt *sqlite.Stmt) error {
			ev := Event{
				Kind:   stmt.ColumnText(0),
				TimeMs: stmt.ColumnFloat(1),
			}
			switch ev.Kind {
			case kindFlip:
				ev.Window = stmt.ColumnText(2)
				ev.Ttype = stmt.ColumnText(3)
				ev.ID = stmt.ColumnText(4)
				ev.From = stmt.ColumnText(5)
				ev.To = stmt.ColumnText(6)
			case kindReroute:
				ev.IP = claims.MaskIP(stmt.ColumnText(7))
				ev.Name = stmt.ColumnText(8)
				ev.FromColo = stmt.ColumnText(9)
				ev.ToColo = stmt.ColumnText(10)
				ev.Country = stmt.ColumnText(11)
				ev.Region = stmt.ColumnText(12)
				ev.Colo = stmt.ColumnText(13)
			}
			out = append(out, ev)
			return nil
		},
	})
	if err != nil {
		return nil, errors.Wrap(err, "query chart_events")
	}
	if out == nil {
		out = []Event{}
	}
	return filterFlipsExplainedByReroute(out), nil
}

// filterFlipsExplainedByReroute drops flips on a nearby REROUTE's from_colo only
// (leave-side holder reshuffle). Keep flips on to_colo / country / region — those
// are real takeovers when the claim becomes top-1.
func filterFlipsExplainedByReroute(evts []Event) []Event {
	var rrs []Event
	for _, e := range evts {
		if e.Kind == kindReroute {
			rrs = append(rrs, e)
		}
	}
	if len(rrs) == 0 {
		return evts
	}
	out := make([]Event, 0, len(evts))
	for _, e := range evts {
		if e.Kind == kindFlip && flipExplainedByReroute(e, rrs) {
			continue
		}
		out = append(out, e)
	}
	return out
}

func flipExplainedByReroute(flip Event, rrs []Event) bool {
	for _, r := range rrs {
		if absFloat(flip.TimeMs-r.TimeMs) > float64(rerouteFlipSlackMs) {
			continue
		}
		if r.FromColo != "" && flip.ID == r.FromColo {
			return true
		}
	}
	return false
}

func absFloat(x float64) float64 {
	if x < 0 {
		return -x
	}
	return x
}
