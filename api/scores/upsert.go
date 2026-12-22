package scores

import (
	"context"

	"github.com/cockroachdb/errors"
	"sean.lane.sh/api/claims"
	"sean.lane.sh/api/events"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

// applyBatchGuarded runs one tx (W2): per claim in order (W4) pre-image → guarded upsert →
// if Changes()>0 apply deltas for scores_all + windows + buckets (W5–W9). Does not advance watermarks.
func (e *Engine) applyBatchGuarded(ctx context.Context, batch []claims.Claim) ([]bool, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if e.inFlightHook != nil {
		e.inFlightHook(1)
		defer e.inFlightHook(-1)
	}
	applied := make([]bool, len(batch))
	if len(batch) == 0 {
		return applied, nil
	}

	if err := e.ensureWriteStmts(); err != nil {
		return nil, err
	}

	if err := sqlitex.ExecuteTransient(e.conn, "BEGIN IMMEDIATE;", nil); err != nil {
		return nil, errors.Wrap(err, "begin apply batch")
	}
	committed := false
	defer func() {
		if !committed {
			_ = sqlitex.ExecuteTransient(e.conn, "ROLLBACK;", nil)
		}
	}()

	wm, err := loadSweepWatermarks(e.conn)
	if err != nil {
		return nil, err
	}

	stmt := e.stmts.claimUpsert
	for i, claim := range batch {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		pre, err := readPreImageStmt(e.stmts, claim.Ip)
		if err != nil {
			return nil, err
		}

		bindClaim(stmt, claim)
		if _, err := stmt.Step(); err != nil {
			return nil, errors.Wrap(err, "step guarded upsert")
		}
		applied[i] = e.conn.Changes() > 0
		if err := stmt.Reset(); err != nil {
			return nil, errors.Wrap(err, "reset guarded upsert")
		}
		if err := stmt.ClearBindings(); err != nil {
			return nil, errors.Wrap(err, "clear bindings")
		}

		if applied[i] {
			post := claimToImage(claim)
			if err := applyDeltas(e.stmts, pre, post, wm); err != nil {
				return nil, err
			}
			if err := insertClaimLog(e.stmts, claim); err != nil {
				return nil, err
			}
			if pre != nil && pre.Colo != nil && post.Colo != nil && *pre.Colo != *post.Colo {
				if err := events.InsertReroute(e.conn, claim.TimeMs, claim.Ip, claim.Name, *pre.Colo, *post.Colo, claim.Country, claim.Region); err != nil {
					return nil, err
				}
			}
		}
	}

	if err := sqlitex.ExecuteTransient(e.conn, "COMMIT;", nil); err != nil {
		return nil, errors.Wrap(err, "commit apply batch")
	}
	committed = true
	return applied, nil
}

func bindClaim(stmt *sqlite.Stmt, claim claims.Claim) {
	stmt.SetText("$ip", claim.Ip)
	stmt.SetText("$name", claim.Name)
	stmt.SetInt64("$asn", int64(claim.Asn))
	setDim(stmt, "$colo", claim.Colo)
	setDim(stmt, "$country", claim.Country)
	setDim(stmt, "$region", claim.Region)
	setDim(stmt, "$metro", claim.Metro)
	setDim(stmt, "$city", claim.City)
	stmt.SetFloat("$time_ms", claim.TimeMs)
}

func setDim(stmt *sqlite.Stmt, param, v string) {
	if v == "" {
		stmt.SetNull(param)
		return
	}
	stmt.SetText(param, v)
}

// insertClaimLog appends an applied claim onto the recents tape in the same tx.
func insertClaimLog(stmts *writeStmts, claim claims.Claim) error {
	stmt := stmts.claimLogInsert
	stmt.BindFloat(1, claim.TimeMs)
	stmt.BindText(2, claim.Ip)
	stmt.BindText(3, claim.Name)
	bindDim(stmt, 4, claim.Country)
	bindDim(stmt, 5, claim.Region)
	bindDim(stmt, 6, claim.Colo)
	if _, err := stmt.Step(); err != nil {
		return errors.Wrap(err, "step claim_log insert")
	}
	if err := stmt.Reset(); err != nil {
		return errors.Wrap(err, "reset claim_log insert")
	}
	if err := stmt.ClearBindings(); err != nil {
		return errors.Wrap(err, "clear claim_log bindings")
	}
	return nil
}

func bindDim(stmt *sqlite.Stmt, col int, v string) {
	if v == "" {
		stmt.BindNull(col)
		return
	}
	stmt.BindText(col, v)
}
