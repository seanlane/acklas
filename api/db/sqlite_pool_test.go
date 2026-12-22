package db

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"zombiezen.com/go/sqlite/sqlitex"
)

func TestPool_QueryOnlyRejectsWrites(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pool.db")
	if err := InitSqlite(path); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = CloseSqlite() })

	pool := GetSqlitePool()
	conn, err := pool.Take(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Put(conn)

	err = sqlitex.ExecuteTransient(conn, `
INSERT INTO claims (ip, name, asn, colo, country, region, metro, city, time_ms)
VALUES ('9.9.9.9', 'x', 1, 'SJC', 'US', 'US-CA', NULL, NULL, 1.0);`, nil)
	if err == nil {
		t.Fatal("expected pool write to fail under PRAGMA query_only")
	}
	msg := strings.ToLower(err.Error())
	if !strings.Contains(msg, "readonly") && !strings.Contains(msg, "read-only") && !strings.Contains(msg, "query_only") {
		t.Fatalf("unexpected error (want readonly/query_only): %v", err)
	}
}
