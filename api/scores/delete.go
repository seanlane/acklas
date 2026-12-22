package scores

import (
	"context"

	"github.com/cockroachdb/errors"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

type deleteIPReq struct {
	ctx   context.Context
	ip    string
	reply chan deleteIPResult
}

type deleteIPResult struct {
	ok  bool
	err error
}

type deleteNameReq struct {
	ctx   context.Context
	name  string
	reply chan deleteNameResult
}

type deleteNameResult struct {
	n   int
	err error
}

// DeleteIP removes one claim and applies W5 negatives on the write loop.
func (e *Engine) DeleteIP(ctx context.Context, ip string) (bool, error) {
	if e.closed.Load() {
		return false, ErrClosed
	}
	reply := make(chan deleteIPResult, 1)
	req := deleteIPReq{ctx: ctx, ip: ip, reply: reply}
	select {
	case <-e.stop:
		return false, ErrClosed
	case <-ctx.Done():
		return false, ctx.Err()
	case e.deleteIPReqs <- req:
	}
	select {
	case r := <-reply:
		return r.ok, r.err
	case <-ctx.Done():
		return false, ctx.Err()
	case <-e.stop:
		return false, ErrClosed
	}
}

// DeleteName removes all claims for a name with W5 negatives in one tx.
func (e *Engine) DeleteName(ctx context.Context, name string) (int, error) {
	if e.closed.Load() {
		return 0, ErrClosed
	}
	reply := make(chan deleteNameResult, 1)
	req := deleteNameReq{ctx: ctx, name: name, reply: reply}
	select {
	case <-e.stop:
		return 0, ErrClosed
	case <-ctx.Done():
		return 0, ctx.Err()
	case e.deleteNameReqs <- req:
	}
	select {
	case r := <-reply:
		return r.n, r.err
	case <-ctx.Done():
		return 0, ctx.Err()
	case <-e.stop:
		return 0, ErrClosed
	}
}

func (e *Engine) runDeleteIP(ctx context.Context, ip string) (bool, error) {
	if err := ctx.Err(); err != nil {
		return false, err
	}
	if err := e.ensureWriteStmts(); err != nil {
		return false, err
	}
	if err := sqlitex.ExecuteTransient(e.conn, "BEGIN IMMEDIATE;", nil); err != nil {
		return false, errors.Wrap(err, "begin delete-ip")
	}
	committed := false
	defer func() {
		if !committed {
			_ = sqlitex.ExecuteTransient(e.conn, "ROLLBACK;", nil)
		}
	}()

	ok, err := deleteIPInTx(e.conn, e.stmts, ip)
	if err != nil {
		return false, err
	}
	if err := deleteClaimLogByIP(e.conn, ip); err != nil {
		return false, err
	}
	if err := sqlitex.ExecuteTransient(e.conn, "COMMIT;", nil); err != nil {
		return false, errors.Wrap(err, "commit delete-ip")
	}
	committed = true
	return ok, nil
}

func (e *Engine) runDeleteName(ctx context.Context, name string) (int, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if err := e.ensureWriteStmts(); err != nil {
		return 0, err
	}
	if err := sqlitex.ExecuteTransient(e.conn, "BEGIN IMMEDIATE;", nil); err != nil {
		return 0, errors.Wrap(err, "begin delete-name")
	}
	committed := false
	defer func() {
		if !committed {
			_ = sqlitex.ExecuteTransient(e.conn, "ROLLBACK;", nil)
		}
	}()

	ips, err := listIPsForName(e.conn, name)
	if err != nil {
		return 0, err
	}
	n := 0
	for _, ip := range ips {
		ok, err := deleteIPInTx(e.conn, e.stmts, ip)
		if err != nil {
			return 0, err
		}
		if ok {
			n++
		}
	}
	if err := deleteClaimLogByName(e.conn, name); err != nil {
		return 0, err
	}
	if err := sqlitex.ExecuteTransient(e.conn, "COMMIT;", nil); err != nil {
		return 0, errors.Wrap(err, "commit delete-name")
	}
	committed = true
	return n, nil
}

func listIPsForName(conn *sqlite.Conn, name string) ([]string, error) {
	var ips []string
	err := sqlitex.ExecuteTransient(conn, `SELECT ip FROM claims WHERE name = ?;`, &sqlitex.ExecOptions{
		Args: []any{name},
		ResultFunc: func(stmt *sqlite.Stmt) error {
			ips = append(ips, stmt.ColumnText(0))
			return nil
		},
	})
	return ips, errors.Wrap(err, "list ips for name")
}

// deleteIPInTx deletes the claim row then applies W5 negatives. Caller owns the tx.
// Pre-image is captured first; the row MUST be gone before negatives so W9 MAX
// repair (SELECT MAX(time_ms) FROM claims …) cannot see the deleted IP.
func deleteIPInTx(conn *sqlite.Conn, stmts *writeStmts, ip string) (bool, error) {
	pre, err := readPreImageStmt(stmts, ip)
	if err != nil {
		return false, err
	}
	if pre == nil {
		return false, nil
	}
	wm, err := loadSweepWatermarks(conn)
	if err != nil {
		return false, err
	}
	err = sqlitex.ExecuteTransient(conn, `DELETE FROM claims WHERE ip = ?;`, &sqlitex.ExecOptions{
		Args: []any{ip},
	})
	if err != nil {
		return false, errors.Wrap(err, "delete claim")
	}
	dims := []struct {
		ttype string
		val   *string
	}{
		{"colo", pre.Colo},
		{"region", pre.Region},
		{"country", pre.Country},
	}
	for _, d := range dims {
		if d.val == nil {
			continue
		}
		if err := applyNegative(stmts, pre.Name, d.ttype, *d.val, pre.TimeMs, wm); err != nil {
			return false, err
		}
	}
	return true, nil
}

func deleteClaimLogByIP(conn *sqlite.Conn, ip string) error {
	err := sqlitex.ExecuteTransient(conn, `DELETE FROM claim_log WHERE ip = ?;`, &sqlitex.ExecOptions{
		Args: []any{ip},
	})
	return errors.Wrap(err, "delete claim_log by ip")
}

func deleteClaimLogByName(conn *sqlite.Conn, name string) error {
	err := sqlitex.ExecuteTransient(conn, `DELETE FROM claim_log WHERE name = ?;`, &sqlitex.ExecOptions{
		Args: []any{name},
	})
	return errors.Wrap(err, "delete claim_log by name")
}
