package reference_test

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"sean.lane.sh/api/scores/reference"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

func openSeeded(t *testing.T) *sqlite.Conn {
	t.Helper()
	seedPath := filepath.Join("..", "testdata", "claims_seed.sql")
	sqlBytes, err := os.ReadFile(seedPath)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "ref.db")
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadWrite|sqlite.OpenCreate)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	if err := sqlitex.ExecuteScript(conn, string(sqlBytes), nil); err != nil {
		t.Fatal(err)
	}
	return conn
}

func TestScoresAll_SeededExactAndDeterministic(t *testing.T) {
	conn := openSeeded(t)

	want := []reference.ScoresAllRow{
		// colo — order (ttype, territory, name)
		{Name: "alice", TType: "colo", Territory: "SJC", IPCount: 2, LatestMs: 2000},
		{Name: "bob", TType: "colo", Territory: "SJC", IPCount: 1, LatestMs: 3000},
		{Name: "bob", TType: "colo", Territory: "SLC", IPCount: 1, LatestMs: 1500},
		// country
		{Name: "carol", TType: "country", Territory: "CA", IPCount: 1, LatestMs: 2500},
		{Name: "alice", TType: "country", Territory: "US", IPCount: 2, LatestMs: 2000},
		{Name: "bob", TType: "country", Territory: "US", IPCount: 2, LatestMs: 3000},
		// region
		{Name: "carol", TType: "region", Territory: "CA-ON", IPCount: 1, LatestMs: 2500},
		{Name: "alice", TType: "region", Territory: "US-CA", IPCount: 2, LatestMs: 2000},
		{Name: "bob", TType: "region", Territory: "US-UT", IPCount: 1, LatestMs: 1500},
	}

	got1, err := reference.ScoresAll(conn)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got1, want) {
		t.Fatalf("first run mismatch\ngot:  %#v\nwant: %#v", got1, want)
	}

	got2, err := reference.ScoresAll(conn)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got2, got1) {
		t.Fatalf("non-deterministic across runs\n1: %#v\n2: %#v", got1, got2)
	}
}

func TestScoresAll_NilConn(t *testing.T) {
	if _, err := reference.ScoresAll(nil); err == nil {
		t.Fatal("expected error")
	}
}

func TestScoresAll_ReadOnlyNoMutation(t *testing.T) {
	conn := openSeeded(t)
	before, err := countClaims(conn)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := reference.ScoresAll(conn); err != nil {
		t.Fatal(err)
	}
	after, err := countClaims(conn)
	if err != nil {
		t.Fatal(err)
	}
	if before != after {
		t.Fatalf("claims mutated: before=%d after=%d", before, after)
	}
}

func countClaims(conn *sqlite.Conn) (int64, error) {
	var n int64
	err := sqlitex.ExecuteTransient(conn, `SELECT COUNT(*) FROM claims`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			n = stmt.ColumnInt64(0)
			return nil
		},
	})
	return n, err
}
