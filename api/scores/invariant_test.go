package scores

import (
	"bytes"
	"log"
	"path/filepath"
	"strings"
	"testing"

	"sean.lane.sh/api/db"
	"zombiezen.com/go/sqlite/sqlitex"
)

func TestA6_RunsEvery100Cycles(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a6.db")
	if err := db.InitSqlite(path); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.CloseSqlite() })

	var buf bytes.Buffer
	log.SetOutput(&buf)
	t.Cleanup(func() { log.SetOutput(nil) }) // restore? better discard to ioutil - use default after
	defer log.SetFlags(log.LstdFlags)

	c := &RefreshCycleCounter{}
	for i := 0; i < 99; i++ {
		c.OnSuccessfulRefresh(t.Context())
	}
	if strings.Contains(buf.String(), "A6") {
		t.Fatalf("A6 should not run on cycle 99: %s", buf.String())
	}
	c.OnSuccessfulRefresh(t.Context())
	// With empty DB, deltas are 0 — no VIOLATION line, but query ran (no error log either).
	// Force mismatch and check cycle 200.
	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO scores_all (name, ttype, territory, ip_count, latest_ms)
VALUES ('x', 'colo', 'SJC', 5, 1);`, nil); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()

	buf.Reset()
	for i := 0; i < 100; i++ {
		c.OnSuccessfulRefresh(t.Context())
	}
	if !strings.Contains(buf.String(), "A6 INVARIANT VIOLATION") || !strings.Contains(buf.String(), "ttype=colo") {
		t.Fatalf("expected colo violation log, got %q", buf.String())
	}
}
