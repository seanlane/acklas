package scores

import (
	"log"

	"github.com/cockroachdb/errors"
	"sean.lane.sh/api/claims"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

type claimImage struct {
	Name    string
	Colo    *string
	Country *string
	Region  *string
	TimeMs  float64
}

// sweepWatermarks maps window_name → watermark (highest expired bucket). Read-only in deltas.
type sweepWatermarks map[string]int64

func loadSweepWatermarks(conn *sqlite.Conn) (sweepWatermarks, error) {
	out := sweepWatermarks{}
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
	for _, w := range windowDefs {
		if _, ok := out[w.name]; !ok {
			return nil, errors.Newf("missing sweep_state row for %s", w.name)
		}
	}
	return out, nil
}

func dimPtr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func claimToImage(c claims.Claim) claimImage {
	return claimImage{
		Name:    c.Name,
		Colo:    dimPtr(c.Colo),
		Country: dimPtr(c.Country),
		Region:  dimPtr(c.Region),
		TimeMs:  c.TimeMs,
	}
}

func readPreImageStmt(s *writeStmts, ip string) (*claimImage, error) {
	stmt := s.preImage
	stmt.BindText(1, ip)
	defer func() {
		_ = stmt.Reset()
		_ = stmt.ClearBindings()
	}()
	hasRow, err := stmt.Step()
	if err != nil {
		return nil, errors.Wrap(err, "read pre-image")
	}
	if !hasRow {
		return nil, nil
	}
	img := claimImage{Name: stmt.ColumnText(0), TimeMs: stmt.ColumnFloat(4)}
	if stmt.ColumnType(1) != sqlite.TypeNull {
		v := stmt.ColumnText(1)
		img.Colo = &v
	}
	if stmt.ColumnType(2) != sqlite.TypeNull {
		v := stmt.ColumnText(2)
		img.Country = &v
	}
	if stmt.ColumnType(3) != sqlite.TypeNull {
		v := stmt.ColumnText(3)
		img.Region = &v
	}
	if img.Colo != nil && *img.Colo == "" {
		img.Colo = nil
	}
	if img.Country != nil && *img.Country == "" {
		img.Country = nil
	}
	if img.Region != nil && *img.Region == "" {
		img.Region = nil
	}
	return &img, nil
}

// applyDeltas applies W5–W9 for scores_all, scores_<W>, and tier buckets. Does not touch watermarks.
func applyDeltas(s *writeStmts, pre *claimImage, post claimImage, wm sweepWatermarks) error {
	dims := []struct {
		ttype string
		pre   *string
		post  *string
	}{
		{"colo", nilOr(pre, func(p *claimImage) *string { return p.Colo }), post.Colo},
		{"region", nilOr(pre, func(p *claimImage) *string { return p.Region }), post.Region},
		{"country", nilOr(pre, func(p *claimImage) *string { return p.Country }), post.Country},
	}
	for _, d := range dims {
		if pre != nil && d.pre != nil {
			if err := applyNegative(s, pre.Name, d.ttype, *d.pre, pre.TimeMs, wm); err != nil {
				return err
			}
		}
		if d.post != nil {
			if err := applyPositive(s, post.Name, d.ttype, *d.post, post.TimeMs, wm); err != nil {
				return err
			}
		}
	}
	return nil
}

func nilOr(pre *claimImage, f func(*claimImage) *string) *string {
	if pre == nil {
		return nil
	}
	return f(pre)
}

func applyPositive(s *writeStmts, name, ttype, territory string, t float64, wm sweepWatermarks) error {
	if err := upsertScoreRow(s, "scores_all", name, ttype, territory, t); err != nil {
		return err
	}
	for _, w := range windowDefs {
		b := bucketOf(t, w.bucketS)
		if b <= wm[w.name] {
			continue
		}
		if err := upsertScoreRow(s, w.scoresTable, name, ttype, territory, t); err != nil {
			return err
		}
	}
	for _, tier := range tierDefs {
		b := bucketOf(t, tier.s)
		if b <= wm[tier.delWM] {
			continue
		}
		if err := upsertBucketRow(s, tier.table, name, ttype, territory, b, t); err != nil {
			return err
		}
	}
	return nil
}

func applyNegative(s *writeStmts, name, ttype, territory string, o float64, wm sweepWatermarks) error {
	if err := decrementScoreRow(s, "scores_all", name, ttype, territory, o, nil); err != nil {
		return err
	}
	for _, w := range windowDefs {
		b := bucketOf(o, w.bucketS)
		if b <= wm[w.name] {
			continue
		}
		boundary := boundaryMs(wm[w.name], w.bucketS)
		if err := decrementScoreRow(s, w.scoresTable, name, ttype, territory, o, &boundary); err != nil {
			return err
		}
	}
	for _, tier := range tierDefs {
		b := bucketOf(o, tier.s)
		if err := decrementBucketRow(s, tier.table, name, ttype, territory, b, o, tier.s); err != nil {
			return err
		}
	}
	return nil
}

func upsertScoreRow(s *writeStmts, table, name, ttype, territory string, t float64) error {
	stmt := s.scoreUpsert[table]
	if stmt == nil {
		return errors.Newf("missing upsert stmt for %s", table)
	}
	stmt.BindText(1, name)
	stmt.BindText(2, ttype)
	stmt.BindText(3, territory)
	stmt.BindFloat(4, t)
	_, err := stmt.Step()
	if err != nil {
		return errors.Wrapf(err, "%s positive delta", table)
	}
	if err := stmt.Reset(); err != nil {
		return errors.Wrapf(err, "%s upsert reset", table)
	}
	return stmt.ClearBindings()
}

func decrementScoreRow(s *writeStmts, table, name, ttype, territory string, o float64, repairBoundary *float64) error {
	stmt := s.scoreDecr[table]
	if stmt == nil {
		return errors.Newf("missing decrement stmt for %s", table)
	}
	stmt.BindText(1, name)
	stmt.BindText(2, ttype)
	stmt.BindText(3, territory)
	hasRow, err := stmt.Step()
	if err != nil {
		_ = stmt.Reset()
		_ = stmt.ClearBindings()
		return errors.Wrapf(err, "%s negative delta", table)
	}
	if !hasRow {
		_ = stmt.Reset()
		_ = stmt.ClearBindings()
		log.Printf("%s missing derived row for (%s,%s,%s); skipping negative delta", table, name, ttype, territory)
		return nil
	}
	ipCount := stmt.ColumnInt64(0)
	latestMs := stmt.ColumnFloat(1)
	if err := stmt.Reset(); err != nil {
		return errors.Wrapf(err, "%s decrement reset", table)
	}
	if err := stmt.ClearBindings(); err != nil {
		return err
	}
	if ipCount < 0 {
		log.Printf("%s ip_count below 0 for (%s,%s,%s); clamping (S5/W12)", table, name, ttype, territory)
		ipCount = 0
	}
	if ipCount == 0 {
		del := s.scoreDel[table]
		del.BindText(1, name)
		del.BindText(2, ttype)
		del.BindText(3, territory)
		_, err := del.Step()
		if err != nil {
			return errors.Wrapf(err, "%s delete zero row", table)
		}
		_ = del.Reset()
		return del.ClearBindings()
	}
	if o >= latestMs {
		maxMs, err := maxClaimTime(s, name, ttype, territory, repairBoundary)
		if err != nil {
			return err
		}
		set := s.scoreLatest[table]
		set.BindFloat(1, maxMs)
		set.BindText(2, name)
		set.BindText(3, ttype)
		set.BindText(4, territory)
		_, err = set.Step()
		if err != nil {
			return errors.Wrapf(err, "W9 %s latest_ms repair", table)
		}
		_ = set.Reset()
		return set.ClearBindings()
	}
	return nil
}

func upsertBucketRow(s *writeStmts, table, name, ttype, territory string, bucket int64, t float64) error {
	stmt := s.bucketUpsert[table]
	if stmt == nil {
		return errors.Newf("missing bucket upsert stmt for %s", table)
	}
	stmt.BindText(1, name)
	stmt.BindText(2, ttype)
	stmt.BindText(3, territory)
	stmt.BindInt64(4, bucket)
	stmt.BindFloat(5, t)
	_, err := stmt.Step()
	if err != nil {
		return errors.Wrapf(err, "%s positive delta", table)
	}
	_ = stmt.Reset()
	return stmt.ClearBindings()
}

func decrementBucketRow(s *writeStmts, table, name, ttype, territory string, bucket int64, o float64, bucketS int64) error {
	stmt := s.bucketDecr[table]
	if stmt == nil {
		return errors.Newf("missing bucket decrement stmt for %s", table)
	}
	stmt.BindText(1, name)
	stmt.BindText(2, ttype)
	stmt.BindText(3, territory)
	stmt.BindInt64(4, bucket)
	hasRow, err := stmt.Step()
	if err != nil {
		_ = stmt.Reset()
		_ = stmt.ClearBindings()
		return errors.Wrapf(err, "%s negative delta", table)
	}
	if !hasRow {
		_ = stmt.Reset()
		_ = stmt.ClearBindings()
		return nil
	}
	ipCount := stmt.ColumnInt64(0)
	maxMs := stmt.ColumnFloat(1)
	_ = stmt.Reset()
	_ = stmt.ClearBindings()
	if ipCount < 0 {
		log.Printf("%s ip_count below 0 for (%s,%s,%s,%d); clamping (S5/W12)", table, name, ttype, territory, bucket)
		ipCount = 0
	}
	if ipCount == 0 {
		del := s.bucketDel[table]
		del.BindText(1, name)
		del.BindText(2, ttype)
		del.BindText(3, territory)
		del.BindInt64(4, bucket)
		_, err := del.Step()
		if err != nil {
			return errors.Wrapf(err, "%s delete zero row", table)
		}
		_ = del.Reset()
		return del.ClearBindings()
	}
	if o >= maxMs {
		repaired, err := maxClaimTimeInBucket(s, name, ttype, territory, bucket, bucketS)
		if err != nil {
			return err
		}
		set := s.bucketMax[table]
		set.BindFloat(1, repaired)
		set.BindText(2, name)
		set.BindText(3, ttype)
		set.BindText(4, territory)
		set.BindInt64(5, bucket)
		_, err = set.Step()
		if err != nil {
			return errors.Wrapf(err, "%s max_ms repair", table)
		}
		_ = set.Reset()
		return set.ClearBindings()
	}
	return nil
}

// maxClaimTimeConn is used by sweep (rare path); apply uses the prepared variant.
func maxClaimTimeConn(conn *sqlite.Conn, name, ttype, territory string, boundary *float64) (float64, error) {
	dimCol := map[string]string{"colo": "colo", "region": "region", "country": "country"}[ttype]
	if dimCol == "" {
		return 0, errors.Newf("bad ttype %q", ttype)
	}
	sql := `SELECT MAX(time_ms) FROM claims WHERE name = ? AND ` + dimCol + ` = ?`
	args := []any{name, territory}
	if boundary != nil {
		sql += ` AND time_ms >= ?`
		args = append(args, *boundary)
	}
	sql += `;`
	var maxMs float64
	err := sqlitex.ExecuteTransient(conn, sql, &sqlitex.ExecOptions{
		Args: args,
		ResultFunc: func(stmt *sqlite.Stmt) error {
			if stmt.ColumnType(0) != sqlite.TypeNull {
				maxMs = stmt.ColumnFloat(0)
			}
			return nil
		},
	})
	if err != nil {
		return 0, errors.Wrap(err, "W9 MAX(time_ms)")
	}
	return maxMs, nil
}

func maxClaimTime(s *writeStmts, name, ttype, territory string, boundary *float64) (float64, error) {
	var stmt *sqlite.Stmt
	if boundary != nil {
		stmt = s.maxClaimBound[ttype]
	} else {
		stmt = s.maxClaim[ttype]
	}
	if stmt == nil {
		return 0, errors.Newf("bad ttype %q", ttype)
	}
	stmt.BindText(1, name)
	stmt.BindText(2, territory)
	if boundary != nil {
		stmt.BindFloat(3, *boundary)
	}
	hasRow, err := stmt.Step()
	if err != nil {
		_ = stmt.Reset()
		_ = stmt.ClearBindings()
		return 0, errors.Wrap(err, "W9 MAX(time_ms)")
	}
	var maxMs float64
	if hasRow && stmt.ColumnType(0) != sqlite.TypeNull {
		maxMs = stmt.ColumnFloat(0)
	}
	_ = stmt.Reset()
	_ = stmt.ClearBindings()
	return maxMs, nil
}

func maxClaimTimeInBucket(s *writeStmts, name, ttype, territory string, bucket, bucketS int64) (float64, error) {
	stmt := s.maxClaimBucket[ttype]
	if stmt == nil {
		return 0, errors.Newf("bad ttype %q", ttype)
	}
	stmt.BindText(1, name)
	stmt.BindText(2, territory)
	stmt.BindInt64(3, bucketS)
	stmt.BindInt64(4, bucket)
	hasRow, err := stmt.Step()
	if err != nil {
		_ = stmt.Reset()
		_ = stmt.ClearBindings()
		return 0, errors.Wrap(err, "bucket MAX(time_ms)")
	}
	var maxMs float64
	if hasRow && stmt.ColumnType(0) != sqlite.TypeNull {
		maxMs = stmt.ColumnFloat(0)
	}
	_ = stmt.Reset()
	_ = stmt.ClearBindings()
	return maxMs, nil
}
