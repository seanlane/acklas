package scores

import (
	"sean.lane.sh/api/claims"

	"github.com/cockroachdb/errors"
	"zombiezen.com/go/sqlite"
)

// writeStmts holds long-lived prepared statements for the single-writer conn.
// Only the write loop may use them.
type writeStmts struct {
	preImage       *sqlite.Stmt
	claimUpsert    *sqlite.Stmt
	claimLogInsert *sqlite.Stmt

	scoreUpsert map[string]*sqlite.Stmt
	scoreDecr   map[string]*sqlite.Stmt
	scoreDel    map[string]*sqlite.Stmt
	scoreLatest map[string]*sqlite.Stmt

	bucketUpsert map[string]*sqlite.Stmt
	bucketDecr   map[string]*sqlite.Stmt
	bucketDel    map[string]*sqlite.Stmt
	bucketMax    map[string]*sqlite.Stmt

	maxClaim       map[string]*sqlite.Stmt // ttype → no boundary
	maxClaimBound  map[string]*sqlite.Stmt // ttype → with time_ms >= ?
	maxClaimBucket map[string]*sqlite.Stmt // ttype → bucket max
}

func (e *Engine) ensureWriteStmts() error {
	if e.stmts != nil {
		return nil
	}
	s, err := prepareWriteStmts(e.conn)
	if err != nil {
		return err
	}
	e.stmts = s
	return nil
}

func (e *Engine) finalizeWriteStmts() {
	if e.stmts == nil {
		return
	}
	e.stmts.finalize()
	e.stmts = nil
}

func prepareWriteStmts(conn *sqlite.Conn) (*writeStmts, error) {
	s := &writeStmts{
		scoreUpsert:    make(map[string]*sqlite.Stmt),
		scoreDecr:      make(map[string]*sqlite.Stmt),
		scoreDel:       make(map[string]*sqlite.Stmt),
		scoreLatest:    make(map[string]*sqlite.Stmt),
		bucketUpsert:   make(map[string]*sqlite.Stmt),
		bucketDecr:     make(map[string]*sqlite.Stmt),
		bucketDel:      make(map[string]*sqlite.Stmt),
		bucketMax:      make(map[string]*sqlite.Stmt),
		maxClaim:       make(map[string]*sqlite.Stmt),
		maxClaimBound:  make(map[string]*sqlite.Stmt),
		maxClaimBucket: make(map[string]*sqlite.Stmt),
	}
	var err error
	fail := func(wrap string) (*writeStmts, error) {
		s.finalize()
		return nil, errors.Wrap(err, wrap)
	}

	s.preImage, err = conn.Prepare(`SELECT name, colo, country, region, time_ms FROM claims WHERE ip = ?`)
	if err != nil {
		return fail("prepare pre-image")
	}
	s.claimUpsert, err = conn.Prepare(claims.GuardedUpsertSQL)
	if err != nil {
		return fail("prepare claim upsert")
	}
	s.claimLogInsert, err = conn.Prepare(`INSERT INTO claim_log (time_ms, ip, name, country, region, colo) VALUES (?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return fail("prepare claim_log insert")
	}

	scoreTables := []string{"scores_all"}
	for _, w := range windowDefs {
		scoreTables = append(scoreTables, w.scoresTable)
	}
	for _, table := range scoreTables {
		s.scoreUpsert[table], err = conn.Prepare(`
INSERT INTO ` + table + ` (name, ttype, territory, ip_count, latest_ms)
VALUES (?, ?, ?, 1, ?)
ON CONFLICT(name, ttype, territory) DO UPDATE SET
  ip_count = ` + table + `.ip_count + 1,
  latest_ms = CASE
    WHEN excluded.latest_ms > ` + table + `.latest_ms THEN excluded.latest_ms
    ELSE ` + table + `.latest_ms
  END`)
		if err != nil {
			return fail("prepare " + table + " upsert")
		}
		s.scoreDecr[table], err = conn.Prepare(`
UPDATE ` + table + `
SET ip_count = ip_count - 1
WHERE name = ? AND ttype = ? AND territory = ?
RETURNING ip_count, latest_ms`)
		if err != nil {
			return fail("prepare " + table + " decrement")
		}
		s.scoreDel[table], err = conn.Prepare(`DELETE FROM ` + table + ` WHERE name = ? AND ttype = ? AND territory = ?`)
		if err != nil {
			return fail("prepare " + table + " delete")
		}
		s.scoreLatest[table], err = conn.Prepare(`UPDATE ` + table + ` SET latest_ms = ? WHERE name = ? AND ttype = ? AND territory = ?`)
		if err != nil {
			return fail("prepare " + table + " latest")
		}
	}

	for _, tier := range tierDefs {
		table := tier.table
		s.bucketUpsert[table], err = conn.Prepare(`
INSERT INTO ` + table + ` (name, ttype, territory, bucket, ip_count, max_ms)
VALUES (?, ?, ?, ?, 1, ?)
ON CONFLICT(name, ttype, territory, bucket) DO UPDATE SET
  ip_count = ` + table + `.ip_count + 1,
  max_ms = CASE
    WHEN excluded.max_ms > ` + table + `.max_ms THEN excluded.max_ms
    ELSE ` + table + `.max_ms
  END`)
		if err != nil {
			return fail("prepare " + table + " upsert")
		}
		s.bucketDecr[table], err = conn.Prepare(`
UPDATE ` + table + `
SET ip_count = ip_count - 1
WHERE name = ? AND ttype = ? AND territory = ? AND bucket = ?
RETURNING ip_count, max_ms`)
		if err != nil {
			return fail("prepare " + table + " decrement")
		}
		s.bucketDel[table], err = conn.Prepare(`DELETE FROM ` + table + ` WHERE name = ? AND ttype = ? AND territory = ? AND bucket = ?`)
		if err != nil {
			return fail("prepare " + table + " delete")
		}
		s.bucketMax[table], err = conn.Prepare(`UPDATE ` + table + ` SET max_ms = ? WHERE name = ? AND ttype = ? AND territory = ? AND bucket = ?`)
		if err != nil {
			return fail("prepare " + table + " max_ms")
		}
	}

	for _, ttype := range []string{"colo", "region", "country"} {
		dimCol := ttype
		s.maxClaim[ttype], err = conn.Prepare(`SELECT MAX(time_ms) FROM claims WHERE name = ? AND ` + dimCol + ` = ?`)
		if err != nil {
			return fail("prepare maxClaim " + ttype)
		}
		s.maxClaimBound[ttype], err = conn.Prepare(`SELECT MAX(time_ms) FROM claims WHERE name = ? AND ` + dimCol + ` = ? AND time_ms >= ?`)
		if err != nil {
			return fail("prepare maxClaimBound " + ttype)
		}
		s.maxClaimBucket[ttype], err = conn.Prepare(`SELECT MAX(time_ms) FROM claims WHERE name = ? AND ` + dimCol + ` = ?
  AND CAST(time_ms / ? AS INTEGER) = ?`)
		if err != nil {
			return fail("prepare maxClaimBucket " + ttype)
		}
	}

	return s, nil
}

func (s *writeStmts) finalize() {
	if s == nil {
		return
	}
	finalize := func(st *sqlite.Stmt) {
		if st != nil {
			_ = st.Finalize()
		}
	}
	finalize(s.preImage)
	finalize(s.claimUpsert)
	finalize(s.claimLogInsert)
	for _, st := range s.scoreUpsert {
		finalize(st)
	}
	for _, st := range s.scoreDecr {
		finalize(st)
	}
	for _, st := range s.scoreDel {
		finalize(st)
	}
	for _, st := range s.scoreLatest {
		finalize(st)
	}
	for _, st := range s.bucketUpsert {
		finalize(st)
	}
	for _, st := range s.bucketDecr {
		finalize(st)
	}
	for _, st := range s.bucketDel {
		finalize(st)
	}
	for _, st := range s.bucketMax {
		finalize(st)
	}
	for _, st := range s.maxClaim {
		finalize(st)
	}
	for _, st := range s.maxClaimBound {
		finalize(st)
	}
	for _, st := range s.maxClaimBucket {
		finalize(st)
	}
}
