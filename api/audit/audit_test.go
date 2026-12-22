package audit_test

import (
	"bytes"
	"path/filepath"
	"strings"
	"testing"

	"sean.lane.sh/api/audit"
	"sean.lane.sh/api/db"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

func setupDB(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "audit.db")
	if err := db.InitSqlite(path); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.CloseSqlite() })

	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	seed := `
INSERT INTO claims (ip, name, asn, colo, country, region, metro, city, time_ms) VALUES
  ('1.1.1.1', 'alice', 1, 'SJC', 'US', 'US-CA', NULL, 'x', 1000.0),
  ('1.1.1.2', 'bob',   2, 'SLC', 'US', 'US-UT', NULL, 'y', 2000.0);
`
	if err := sqlitex.ExecuteScript(conn, seed, nil); err != nil {
		t.Fatal(err)
	}
	// Rebuild-equivalent fill so stored matches reference.
	if err := audit.RunRebuild(path); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestAudit_ExactMatch(t *testing.T) {
	path := setupDB(t)
	var buf bytes.Buffer
	if err := audit.RunAuditTo(path, &buf); err != nil {
		t.Fatalf("audit: %v\n%s", err, buf.String())
	}
	if !strings.Contains(buf.String(), "audit ok") {
		t.Fatalf("unexpected output: %s", buf.String())
	}
}

func TestAudit_PlantedDrift(t *testing.T) {
	path := setupDB(t)
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadWrite)
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `
UPDATE scores_all SET ip_count = ip_count + 99 WHERE name='alice' AND ttype='colo';`, nil); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()

	var buf bytes.Buffer
	err = audit.RunAuditTo(path, &buf)
	if err == nil {
		t.Fatal("expected drift error")
	}
	if !strings.Contains(buf.String(), "DRIFT") {
		t.Fatalf("expected DRIFT report, got %s", buf.String())
	}
}

func TestRebuild_RestoresMatch(t *testing.T) {
	path := setupDB(t)
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadWrite)
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `DELETE FROM scores_all;`, nil); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()

	if err := audit.RunRebuild(path); err != nil {
		t.Fatal(err)
	}
	if err := audit.RunAuditTo(path, &bytes.Buffer{}); err != nil {
		t.Fatalf("after rebuild: %v", err)
	}
}

func TestAudit_PlantedScoresHourDrift(t *testing.T) {
	path := setupDB(t)
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadWrite)
	if err != nil {
		t.Fatal(err)
	}
	// Force a live hour row then corrupt it.
	if err := sqlitex.ExecuteTransient(conn, `
UPDATE sweep_state SET watermark = -1 WHERE window_name='hour';`, nil); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO scores_hour (name, ttype, territory, ip_count, latest_ms)
VALUES ('alice', 'colo', 'SJC', 1, 1000)
ON CONFLICT DO UPDATE SET ip_count = 999;`, nil); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()

	var buf bytes.Buffer
	if err := audit.RunAuditTo(path, &buf); err == nil {
		t.Fatal("expected scores_hour drift")
	}
	if !strings.Contains(buf.String(), "scores_hour") {
		t.Fatalf("expected scores_hour in report: %s", buf.String())
	}
}

func TestAudit_PlantedBucketDrift(t *testing.T) {
	path := setupDB(t)
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadWrite)
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `
UPDATE sweep_state SET watermark = -1 WHERE window_name='hour';`, nil); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO bucket_minute (name, ttype, territory, bucket, ip_count, max_ms)
VALUES ('alice', 'colo', 'SJC', 0, 42, 1000);`, nil); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()

	var buf bytes.Buffer
	if err := audit.RunAuditTo(path, &buf); err == nil {
		t.Fatal("expected bucket_minute drift")
	}
	if !strings.Contains(buf.String(), "bucket_minute") {
		t.Fatalf("expected bucket_minute in report: %s", buf.String())
	}
}

// Import path: empty-string dims → A3 normalization SQL → rebuild → audit clean.
func TestImportNormalize_RebuildAuditClean(t *testing.T) {
	path := filepath.Join(t.TempDir(), "import.db")
	if err := db.InitSqlite(path); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.CloseSqlite() })

	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	seed := `
INSERT INTO claims (ip, name, asn, colo, country, region, metro, city, time_ms) VALUES
  ('1.1.1.1', 'alice', 1, 'SJC', 'US', 'US-CA', 'm', 'c', 1000.0),
  ('1.1.1.2', 'blank', '', '', '', '', '', '', 2000.0);
`
	if err := sqlitex.ExecuteScript(conn, seed, nil); err != nil {
		t.Fatal(err)
	}
	// Mirror api/scripts/import_duckdb_claims.sh normalization (incl. asn).
	if err := sqlitex.ExecuteTransient(conn, `
UPDATE claims SET
  colo = NULLIF(colo, ''),
  country = NULLIF(country, ''),
  region = NULLIF(region, ''),
  metro = NULLIF(metro, ''),
  city = NULLIF(city, ''),
  asn = NULLIF(asn, '');`, nil); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()

	if err := audit.RunRebuild(path); err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	if err := audit.RunAuditTo(path, &buf); err != nil {
		t.Fatalf("audit: %v\n%s", err, buf.String())
	}
}

func TestAuditAndRebuild_LeaveClaimLog(t *testing.T) {
	path := setupDB(t)
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadWrite)
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO claim_log (time_ms, ip, name, country, region, colo) VALUES
  (1000, '1.1.1.1', 'alice', 'US', 'US-CA', 'SJC'),
  (1500, '1.1.1.1', 'erin', 'US', 'US-CA', 'SJC'),
  (2000, '1.1.1.2', 'bob', 'US', 'US-UT', 'SLC');`, nil); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()

	var buf bytes.Buffer
	if err := audit.RunAuditTo(path, &buf); err != nil {
		t.Fatalf("audit with claim_log: %v\n%s", err, buf.String())
	}

	if err := audit.RunRebuild(path); err != nil {
		t.Fatal(err)
	}

	conn, err = sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	var names []string
	if err := sqlitex.ExecuteTransient(conn, `SELECT name FROM claim_log ORDER BY time_ms;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			names = append(names, stmt.ColumnText(0))
			return nil
		},
	}); err != nil {
		t.Fatal(err)
	}
	if len(names) != 3 || names[0] != "alice" || names[1] != "erin" || names[2] != "bob" {
		t.Fatalf("rebuild mutated claim_log: %v", names)
	}
}

func TestRebuild_LockContentionRefuses(t *testing.T) {
	path := setupDB(t)
	holder, err := sqlite.OpenConn(path, sqlite.OpenReadWrite)
	if err != nil {
		t.Fatal(err)
	}
	defer holder.Close()
	if err := sqlitex.ExecuteTransient(holder, `BEGIN EXCLUSIVE;`, nil); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = sqlitex.ExecuteTransient(holder, `ROLLBACK;`, nil) }()

	err = audit.RunRebuild(path)
	if err == nil {
		t.Fatal("expected exclusive lock refusal")
	}
}
