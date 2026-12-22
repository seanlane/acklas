package db

import (
	"bytes"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"sean.lane.sh/api/audit"
	"sean.lane.sh/api/scores/reference"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

func schemaVersion(t *testing.T, conn *sqlite.Conn) int64 {
	t.Helper()
	var v int64
	err := sqlitex.ExecuteTransient(conn, `SELECT version FROM schema_version LIMIT 1;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			v = stmt.ColumnInt64(0)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func readScoresAll(t *testing.T, conn *sqlite.Conn) []map[string]any {
	t.Helper()
	var rows []map[string]any
	err := sqlitex.ExecuteTransient(conn, `
SELECT name, ttype, territory, ip_count, latest_ms
FROM scores_all
ORDER BY ttype, territory, name;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			rows = append(rows, map[string]any{
				"name":      stmt.ColumnText(0),
				"ttype":     stmt.ColumnText(1),
				"territory": stmt.ColumnText(2),
				"ip_count":  stmt.ColumnInt64(3),
				"latest_ms": stmt.ColumnFloat(4),
			})
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return rows
}

func TestMigrateFreshV0ToV2(t *testing.T) {
	path := filepath.Join(t.TempDir(), "fresh.db")
	if err := ensureSchemaWithMigrations(path); err != nil {
		t.Fatal(err)
	}
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	if got := schemaVersion(t, conn); got != 6 {
		t.Fatalf("schema version=%d want 6", got)
	}
	// Empty claims → empty scores_all / windows
	if rows := readScoresAll(t, conn); len(rows) != 0 {
		t.Fatalf("expected empty scores_all, got %#v", rows)
	}
	if n := countTable(t, conn, "scores_hour"); n != 0 {
		t.Fatalf("expected empty scores_hour, got %d", n)
	}
}

func TestMigratePopulatedV1ToV2(t *testing.T) {
	path := filepath.Join(t.TempDir(), "v1.db")
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadWrite|sqlite.OpenCreate)
	if err != nil {
		t.Fatal(err)
	}

	// Manually establish v1 only.
	if err := sqlitex.ExecuteTransient(conn, `BEGIN IMMEDIATE;`, nil); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `CREATE TABLE schema_version (version INTEGER NOT NULL);`, nil); err != nil {
		t.Fatal(err)
	}
	if err := migrateToV1(conn); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `INSERT INTO schema_version (version) VALUES (1);`, nil); err != nil {
		t.Fatal(err)
	}
	seed := `
INSERT INTO claims (ip, name, asn, colo, country, region, metro, city, time_ms) VALUES
  ('1.1.1.1', 'alice', 1, 'SJC', 'US', 'US-CA', NULL, 'x', 1000.0),
  ('1.1.1.2', 'alice', 1, 'SJC', 'US', 'US-CA', NULL, 'x', 2000.0),
  ('1.1.1.3', 'bob',   2, 'SLC', 'US', NULL,    NULL, NULL, 1500.0),
  ('1.1.1.4', 'carol', 3, NULL,  'CA', 'CA-ON', NULL, 'y', 2500.0);
`
	if err := sqlitex.ExecuteScript(conn, seed, nil); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `COMMIT;`, nil); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()

	claimsBefore := countClaimsFile(t, path)

	if err := ensureSchemaWithMigrations(path); err != nil {
		t.Fatal(err)
	}

	conn, err = sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	if got := schemaVersion(t, conn); got != 6 {
		t.Fatalf("schema version=%d want 6", got)
	}
	if countClaimsConn(t, conn) != claimsBefore {
		t.Fatal("claims rows mutated by migration")
	}

	want := []map[string]any{
		{"name": "alice", "ttype": "colo", "territory": "SJC", "ip_count": int64(2), "latest_ms": 2000.0},
		{"name": "bob", "ttype": "colo", "territory": "SLC", "ip_count": int64(1), "latest_ms": 1500.0},
		{"name": "carol", "ttype": "country", "territory": "CA", "ip_count": int64(1), "latest_ms": 2500.0},
		{"name": "alice", "ttype": "country", "territory": "US", "ip_count": int64(2), "latest_ms": 2000.0},
		{"name": "bob", "ttype": "country", "territory": "US", "ip_count": int64(1), "latest_ms": 1500.0},
		{"name": "carol", "ttype": "region", "territory": "CA-ON", "ip_count": int64(1), "latest_ms": 2500.0},
		{"name": "alice", "ttype": "region", "territory": "US-CA", "ip_count": int64(2), "latest_ms": 2000.0},
	}
	got := readScoresAll(t, conn)
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("scores_all mismatch\ngot:  %#v\nwant: %#v", got, want)
	}
}

func TestEnsureSchemaIdempotentAtV2(t *testing.T) {
	path := filepath.Join(t.TempDir(), "idem.db")
	if err := ensureSchemaWithMigrations(path); err != nil {
		t.Fatal(err)
	}
	if err := ensureSchemaWithMigrations(path); err != nil {
		t.Fatal(err)
	}
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if got := schemaVersion(t, conn); got != 6 {
		t.Fatalf("schema version=%d want 6", got)
	}
}

func TestMigratePopulatedV2ToV3_WindowsBucketsWatermarks(t *testing.T) {
	const nowMs int64 = 8_640_000_000 // 100 days
	prev := migrateNowMs
	migrateNowMs = func() int64 { return nowMs }
	t.Cleanup(func() { migrateNowMs = prev })

	wantWM := map[string]int64{}
	for _, w := range windowSpecs {
		wantWM[w.name] = (nowMs - w.wMs) / w.bucket
	}

	// Live in all windows: near now.
	liveMs := float64(nowMs - 1_000)
	// Expired for hour (bucket_minute <= hour wm) but still in longer windows possibly.
	hourWM := wantWM["hour"]
	expiredHourMs := float64((hourWM) * bucketMinuteS) // bucket == wm → not live (need >)

	path := filepath.Join(t.TempDir(), "v2.db")
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadWrite|sqlite.OpenCreate)
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `BEGIN IMMEDIATE;`, nil); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `CREATE TABLE schema_version (version INTEGER NOT NULL);`, nil); err != nil {
		t.Fatal(err)
	}
	if err := migrateToV1(conn); err != nil {
		t.Fatal(err)
	}
	seed := fmt.Sprintf(`
INSERT INTO claims (ip, name, asn, colo, country, region, metro, city, time_ms) VALUES
  ('1.0.0.1', 'alice', 1, 'SJC', 'US', 'US-CA', NULL, 'x', %f),
  ('1.0.0.2', 'bob',   2, 'SLC', 'US', 'US-UT', NULL, 'y', %f);
`, liveMs, expiredHourMs)
	if err := sqlitex.ExecuteScript(conn, seed, nil); err != nil {
		t.Fatal(err)
	}
	if err := migrateToV2(conn); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `INSERT INTO schema_version (version) VALUES (2);`, nil); err != nil {
		t.Fatal(err)
	}
	scoresAllBefore := readScoresAllOnConn(t, conn)
	claimsBefore := countClaimsConn(t, conn)
	if len(scoresAllBefore) == 0 {
		t.Fatal("expected scores_all backfill before v3")
	}
	if err := sqlitex.ExecuteTransient(conn, `COMMIT;`, nil); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()

	if err := ensureSchemaWithMigrations(path); err != nil {
		t.Fatal(err)
	}

	conn, err = sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	if got := schemaVersion(t, conn); got != 6 {
		t.Fatalf("version=%d want 6", got)
	}
	if countClaimsConn(t, conn) != claimsBefore {
		t.Fatal("claims mutated")
	}
	if got := readScoresAll(t, conn); !reflect.DeepEqual(got, scoresAllBefore) {
		t.Fatalf("scores_all mutated by v3\nbefore %#v\nafter %#v", scoresAllBefore, got)
	}

	gotWM := readSweepState(t, conn)
	if !reflect.DeepEqual(gotWM, wantWM) {
		t.Fatalf("watermarks\ngot  %#v\nwant %#v", gotWM, wantWM)
	}

	// alice (live) must appear in scores_hour; bob (hour-expired) must not.
	hourRows := readScoreTable(t, conn, "scores_hour")
	aliceHour, bobHour := false, false
	for _, r := range hourRows {
		if r["name"] == "alice" && r["ttype"] == "colo" {
			aliceHour = true
		}
		if r["name"] == "bob" && r["ttype"] == "colo" {
			bobHour = true
		}
	}
	if !aliceHour {
		t.Fatalf("alice missing from scores_hour: %#v", hourRows)
	}
	if bobHour {
		t.Fatalf("bob should be outside hour window: %#v", hourRows)
	}

	// Boundary membership: t >= (wm+1)*S is live; bucket == wm is not.
	boundaryMs := float64((hourWM + 1) * bucketMinuteS)
	if liveMs < boundaryMs {
		t.Fatalf("test setup: liveMs=%v should be >= boundary %v", liveMs, boundaryMs)
	}
	if expiredHourMs >= boundaryMs {
		t.Fatalf("test setup: expiredHourMs=%v should be < boundary %v", expiredHourMs, boundaryMs)
	}

	// bucket_minute uses hour deletion watermark — alice present, bob absent.
	minBuckets := countBucketRows(t, conn, "bucket_minute", "alice", "colo", "SJC")
	if minBuckets < 1 {
		t.Fatal("expected alice bucket_minute row")
	}
	bobBuckets := countBucketRows(t, conn, "bucket_minute", "bob", "colo", "SLC")
	if bobBuckets != 0 {
		t.Fatalf("bob should have no bucket_minute rows, got %d", bobBuckets)
	}
}

// api/AGENTS.md "Sweeper": bucket_day backfill uses the MONTH deletion watermark (not week).
// A claim with bucket_day in (wm_month, wm_week] must appear in bucket_day and be
// omitted from scores_week — swapping month→week in the backfill would drop it.
func TestMigrateV3_BucketDayUsesMonthDeletionWatermark(t *testing.T) {
	const nowMs int64 = 8_640_000_000 // 100 days
	prev := migrateNowMs
	migrateNowMs = func() int64 { return nowMs }
	t.Cleanup(func() { migrateNowMs = prev })

	wmWeek := reference.FloorDiv(nowMs-windowWeekMs, bucketDayS)
	wmMonth := reference.FloorDiv(nowMs-windowMonthMs, bucketDayS)
	if wmMonth >= wmWeek {
		t.Fatalf("test setup: need wm_month < wm_week, got month=%d week=%d", wmMonth, wmWeek)
	}
	// Midpoint of (wm_month, wm_week].
	midBucket := wmMonth + (wmWeek-wmMonth)/2
	if midBucket <= wmMonth || midBucket > wmWeek {
		t.Fatalf("test setup: midBucket=%d not in (%d, %d]", midBucket, wmMonth, wmWeek)
	}
	midMs := float64(midBucket * bucketDayS)

	path := filepath.Join(t.TempDir(), "v2-bucket-day.db")
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadWrite|sqlite.OpenCreate)
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `BEGIN IMMEDIATE;`, nil); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `CREATE TABLE schema_version (version INTEGER NOT NULL);`, nil); err != nil {
		t.Fatal(err)
	}
	if err := migrateToV1(conn); err != nil {
		t.Fatal(err)
	}
	seed := fmt.Sprintf(`
INSERT INTO claims (ip, name, asn, colo, country, region, metro, city, time_ms) VALUES
  ('1.0.0.3', 'carol', 3, 'DEN', 'US', 'US-CO', NULL, 'z', %f);
`, midMs)
	if err := sqlitex.ExecuteScript(conn, seed, nil); err != nil {
		t.Fatal(err)
	}
	if err := migrateToV2(conn); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `INSERT INTO schema_version (version) VALUES (2);`, nil); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `COMMIT;`, nil); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()

	if err := ensureSchemaWithMigrations(path); err != nil {
		t.Fatal(err)
	}

	conn, err = sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	// bucket_day ← month watermark: carol present.
	dayBuckets := countBucketRows(t, conn, "bucket_day", "carol", "colo", "DEN")
	if dayBuckets < 1 {
		t.Fatal("expected carol bucket_day row (month deletion watermark)")
	}
	// scores_week uses week watermark: carol's bucket_day <= wm_week → omitted.
	weekRows := readScoreTable(t, conn, "scores_week")
	for _, r := range weekRows {
		if r["name"] == "carol" {
			t.Fatalf("carol should be outside scores_week (bucket_day in (wm_month, wm_week]): %#v", weekRows)
		}
	}
	// scores_month uses month watermark: carol's bucket_day > wm_month → present.
	monthRows := readScoreTable(t, conn, "scores_month")
	carolMonth := false
	for _, r := range monthRows {
		if r["name"] == "carol" && r["ttype"] == "colo" {
			carolMonth = true
		}
	}
	if !carolMonth {
		t.Fatalf("carol missing from scores_month: %#v", monthRows)
	}
}

func TestEnsureSchemaIdempotentAtV3(t *testing.T) {
	path := filepath.Join(t.TempDir(), "idem3.db")
	if err := ensureSchemaWithMigrations(path); err != nil {
		t.Fatal(err)
	}
	wm1 := readSweepStateFile(t, path)
	if err := ensureSchemaWithMigrations(path); err != nil {
		t.Fatal(err)
	}
	wm2 := readSweepStateFile(t, path)
	if !reflect.DeepEqual(wm1, wm2) {
		t.Fatalf("idempotent ensure changed watermarks\n1 %#v\n2 %#v", wm1, wm2)
	}
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if got := schemaVersion(t, conn); got != 6 {
		t.Fatalf("version=%d want 6", got)
	}
}

func countTable(t *testing.T, conn *sqlite.Conn, table string) int64 {
	t.Helper()
	var n int64
	err := sqlitex.ExecuteTransient(conn, "SELECT COUNT(*) FROM "+table+";", &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			n = stmt.ColumnInt64(0)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func readScoresAllOnConn(t *testing.T, conn *sqlite.Conn) []map[string]any {
	return readScoresAll(t, conn)
}

func readSweepState(t *testing.T, conn *sqlite.Conn) map[string]int64 {
	t.Helper()
	out := map[string]int64{}
	err := sqlitex.ExecuteTransient(conn, `SELECT window_name, watermark FROM sweep_state ORDER BY window_name;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			out[stmt.ColumnText(0)] = stmt.ColumnInt64(1)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func readSweepStateFile(t *testing.T, path string) map[string]int64 {
	t.Helper()
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	return readSweepState(t, conn)
}

func readScoreTable(t *testing.T, conn *sqlite.Conn, table string) []map[string]any {
	t.Helper()
	var rows []map[string]any
	err := sqlitex.ExecuteTransient(conn, `
SELECT name, ttype, territory, ip_count, latest_ms FROM `+table+` ORDER BY ttype, territory, name;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			rows = append(rows, map[string]any{
				"name": stmt.ColumnText(0), "ttype": stmt.ColumnText(1), "territory": stmt.ColumnText(2),
				"ip_count": stmt.ColumnInt64(3), "latest_ms": stmt.ColumnFloat(4),
			})
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return rows
}

func countBucketRows(t *testing.T, conn *sqlite.Conn, table, name, ttype, territory string) int64 {
	t.Helper()
	var n int64
	err := sqlitex.ExecuteTransient(conn, `
SELECT COUNT(*) FROM `+table+` WHERE name=? AND ttype=? AND territory=?;`, &sqlitex.ExecOptions{
		Args: []any{name, ttype, territory},
		ResultFunc: func(stmt *sqlite.Stmt) error {
			n = stmt.ColumnInt64(0)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func countClaimsFile(t *testing.T, path string) int64 {
	t.Helper()
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	return countClaimsConn(t, conn)
}

func countClaimsConn(t *testing.T, conn *sqlite.Conn) int64 {
	t.Helper()
	var n int64
	err := sqlitex.ExecuteTransient(conn, `SELECT COUNT(*) FROM claims;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			n = stmt.ColumnInt64(0)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func seedV3WithEmptyDims(t *testing.T, path string) (sweepBefore map[string]int64, validScoresAll int) {
	t.Helper()
	const nowMs int64 = 8_640_000_000
	prev := migrateNowMs
	migrateNowMs = func() int64 { return nowMs }
	t.Cleanup(func() { migrateNowMs = prev })

	conn, err := sqlite.OpenConn(path, sqlite.OpenReadWrite|sqlite.OpenCreate)
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `BEGIN IMMEDIATE;`, nil); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `CREATE TABLE schema_version (version INTEGER NOT NULL);`, nil); err != nil {
		t.Fatal(err)
	}
	if err := migrateToV1(conn); err != nil {
		t.Fatal(err)
	}
	// Valid claim + claim with every nullable field empty (sqlite3 .import style).
	seed := `
INSERT INTO claims (ip, name, asn, colo, country, region, metro, city, time_ms) VALUES
  ('10.0.0.1', 'alice', 1, 'SJC', 'US', 'US-CA', 'm', 'c', 1000.0),
  ('10.0.0.2', 'empty', '', '', '', '', '', '', 2000.0);
`
	if err := sqlitex.ExecuteScript(conn, seed, nil); err != nil {
		t.Fatal(err)
	}
	if err := migrateToV2(conn); err != nil {
		t.Fatal(err)
	}
	if err := migrateToV3(conn); err != nil {
		t.Fatal(err)
	}
	// Force asn to empty text (INTEGER affinity turns INSERT '' into 0).
	if err := sqlitex.ExecuteTransient(conn, `
UPDATE claims SET asn = CAST('' AS TEXT) WHERE ip = '10.0.0.2';`, nil); err != nil {
		t.Fatal(err)
	}
	// v2/v3 backfill plants territory='' from '' dimensions; ensure every derived table has at least one.
	for _, table := range []string{"scores_all", "scores_hour", "scores_day", "scores_week", "scores_month"} {
		if n := countEmptyTerritory(t, conn, table); n == 0 {
			sql := fmt.Sprintf(`
INSERT INTO %s (name, ttype, territory, ip_count, latest_ms)
VALUES ('empty', 'colo', '', 1, 2000.0);`, table)
			if err := sqlitex.ExecuteTransient(conn, sql, nil); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, table := range []string{"bucket_minute", "bucket_hour", "bucket_day"} {
		if n := countEmptyTerritory(t, conn, table); n == 0 {
			sql := fmt.Sprintf(`
INSERT INTO %s (name, ttype, territory, bucket, ip_count, max_ms)
VALUES ('empty', 'colo', '', 0, 1, 2000.0);`, table)
			if err := sqlitex.ExecuteTransient(conn, sql, nil); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := sqlitex.ExecuteTransient(conn, `INSERT INTO schema_version (version) VALUES (3);`, nil); err != nil {
		t.Fatal(err)
	}
	sweepBefore = readSweepState(t, conn)
	validScoresAll = 0
	for _, r := range readScoresAll(t, conn) {
		if r["territory"] != "" {
			validScoresAll++
		}
	}
	if validScoresAll == 0 {
		t.Fatal("expected nonempty aggregate rows before v4")
	}
	emptyDerived := 0
	for _, table := range []string{
		"scores_all", "scores_hour", "scores_day", "scores_week", "scores_month",
		"bucket_minute", "bucket_hour", "bucket_day",
	} {
		emptyDerived += int(countEmptyTerritory(t, conn, table))
	}
	if emptyDerived == 0 {
		t.Fatal("expected stale territory='' rows before v4")
	}
	if err := sqlitex.ExecuteTransient(conn, `COMMIT;`, nil); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()
	return sweepBefore, validScoresAll
}

func claimDimNull(t *testing.T, conn *sqlite.Conn, ip, col string) bool {
	t.Helper()
	var isNull bool
	err := sqlitex.ExecuteTransient(conn, `SELECT `+col+` IS NULL FROM claims WHERE ip = ?;`, &sqlitex.ExecOptions{
		Args: []any{ip},
		ResultFunc: func(stmt *sqlite.Stmt) error {
			isNull = stmt.ColumnInt(0) == 1
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return isNull
}

func countEmptyTerritory(t *testing.T, conn *sqlite.Conn, table string) int64 {
	t.Helper()
	var n int64
	err := sqlitex.ExecuteTransient(conn, `SELECT COUNT(*) FROM `+table+` WHERE territory = '';`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			n = stmt.ColumnInt64(0)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func TestMigrateV3ToV4_EmptyStringDims(t *testing.T) {
	path := filepath.Join(t.TempDir(), "v3empty.db")
	sweepBefore, validBefore := seedV3WithEmptyDims(t, path)

	if err := ensureSchemaWithMigrations(path); err != nil {
		t.Fatal(err)
	}

	func() {
		conn, err := sqlite.OpenConn(path, sqlite.OpenReadOnly)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()

		if got := schemaVersion(t, conn); got != 6 {
			t.Fatalf("version=%d want 6", got)
		}
		for _, col := range []string{"asn", "colo", "country", "region", "metro", "city"} {
			if !claimDimNull(t, conn, "10.0.0.2", col) {
				t.Fatalf("expected %s NULL after v4", col)
			}
		}
		if claimDimNull(t, conn, "10.0.0.1", "colo") {
			t.Fatal("valid claim colo must remain non-NULL")
		}
		for _, table := range []string{
			"scores_all", "scores_hour", "scores_day", "scores_week", "scores_month",
			"bucket_minute", "bucket_hour", "bucket_day",
		} {
			if n := countEmptyTerritory(t, conn, table); n != 0 {
				t.Fatalf("%s still has %d territory='' rows", table, n)
			}
		}
		gotValid := 0
		for _, r := range readScoresAll(t, conn) {
			if r["territory"] != "" {
				gotValid++
			}
		}
		if gotValid != validBefore {
			t.Fatalf("valid scores_all rows=%d want %d", gotValid, validBefore)
		}
		if got := readSweepState(t, conn); !reflect.DeepEqual(got, sweepBefore) {
			t.Fatalf("sweep_state changed\nbefore %#v\nafter %#v", sweepBefore, got)
		}
	}()

	var buf bytes.Buffer
	if err := audit.RunAuditTo(path, &buf); err != nil {
		t.Fatalf("audit after v4: %v\n%s", err, buf.String())
	}
}

func TestEnsureSchemaIdempotentAtV4(t *testing.T) {
	path := filepath.Join(t.TempDir(), "idem4.db")
	_, _ = seedV3WithEmptyDims(t, path)
	if err := ensureSchemaWithMigrations(path); err != nil {
		t.Fatal(err)
	}
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	rows1 := readScoresAll(t, conn)
	wm1 := readSweepState(t, conn)
	_ = conn.Close()

	if err := ensureSchemaWithMigrations(path); err != nil {
		t.Fatal(err)
	}
	conn, err = sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if got := schemaVersion(t, conn); got != 6 {
		t.Fatalf("version=%d want 6", got)
	}
	if !reflect.DeepEqual(readScoresAll(t, conn), rows1) {
		t.Fatal("idempotent v4 reopen mutated scores_all")
	}
	if !reflect.DeepEqual(readSweepState(t, conn), wm1) {
		t.Fatal("idempotent v4 reopen mutated sweep_state")
	}
}

func TestMigrateToV4_RollbackOnInjectedFailure(t *testing.T) {
	path := filepath.Join(t.TempDir(), "v4fail.db")
	sweepBefore, _ := seedV3WithEmptyDims(t, path)

	migrateToV4AfterNormalize = func(*sqlite.Conn) error {
		return errors.New("injected v4 failure")
	}
	t.Cleanup(func() { migrateToV4AfterNormalize = nil })

	if err := ensureSchemaWithMigrations(path); err == nil {
		t.Fatal("expected migration error")
	}

	conn, err := sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if got := schemaVersion(t, conn); got != 3 {
		t.Fatalf("version after rollback=%d want 3", got)
	}
	// Empty strings must still be present (normalize rolled back).
	if claimDimNull(t, conn, "10.0.0.2", "colo") {
		t.Fatal("colo should still be empty string at v3 after rollback")
	}
	if n := countEmptyTerritory(t, conn, "scores_all"); n == 0 {
		t.Fatal("stale empty-territory rows should remain after rollback")
	}
	if got := readSweepState(t, conn); !reflect.DeepEqual(got, sweepBefore) {
		t.Fatalf("sweep_state changed on failed migration\nbefore %#v\nafter %#v", sweepBefore, got)
	}
}

func seedV5(t *testing.T, path string) {
	t.Helper()
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadWrite|sqlite.OpenCreate)
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `BEGIN IMMEDIATE;`, nil); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `CREATE TABLE schema_version (version INTEGER NOT NULL);`, nil); err != nil {
		t.Fatal(err)
	}
	for _, migrate := range []func(*sqlite.Conn) error{migrateToV1, migrateToV2, migrateToV3, migrateToV4, migrateToV5} {
		if err := migrate(conn); err != nil {
			t.Fatal(err)
		}
	}
	if err := sqlitex.ExecuteTransient(conn, `INSERT INTO schema_version (version) VALUES (5);`, nil); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `COMMIT;`, nil); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()
}

func tableSQL(t *testing.T, conn *sqlite.Conn, name string) string {
	t.Helper()
	var sql string
	err := sqlitex.ExecuteTransient(conn, `SELECT sql FROM sqlite_master WHERE type='table' AND name=?;`, &sqlitex.ExecOptions{
		Args: []any{name},
		ResultFunc: func(stmt *sqlite.Stmt) error {
			sql = stmt.ColumnText(0)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return sql
}

func tableExists(t *testing.T, conn *sqlite.Conn, name string) bool {
	t.Helper()
	return tableSQL(t, conn, name) != ""
}

func TestMigrateFreshToV6_ClaimLog(t *testing.T) {
	path := filepath.Join(t.TempDir(), "fresh-v6.db")
	if err := ensureSchemaWithMigrations(path); err != nil {
		t.Fatal(err)
	}
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if got := schemaVersion(t, conn); got != 6 {
		t.Fatalf("schema version=%d want 6", got)
	}
	sql := tableSQL(t, conn, "claim_log")
	if sql == "" {
		t.Fatal("claim_log missing")
	}
	if !strings.Contains(sql, "INTEGER PRIMARY KEY") {
		t.Fatalf("claim_log ddl=%q", sql)
	}
	if strings.Contains(strings.ToUpper(sql), "AUTOINCREMENT") {
		t.Fatalf("claim_log must not use AUTOINCREMENT: %q", sql)
	}
	if n := countTable(t, conn, "claim_log"); n != 0 {
		t.Fatalf("fresh claim_log=%d want 0", n)
	}
	for _, name := range []string{"chart_events", "holder_snapshot", "claims", "scores_all"} {
		if !tableExists(t, conn, name) {
			t.Fatalf("missing %s", name)
		}
	}
}

func TestMigrateV5ToV6_BackfillsOccupancy(t *testing.T) {
	path := filepath.Join(t.TempDir(), "v5.db")
	seedV5(t, path)

	conn, err := sqlite.OpenConn(path, sqlite.OpenReadWrite)
	if err != nil {
		t.Fatal(err)
	}
	now := float64(1_700_000_000_000)
	old := now - 90_000_000 // >24h
	if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO claims (ip, name, asn, colo, country, region, metro, city, time_ms) VALUES
  ('203.0.113.5', 'alice', 1, 'SJC', 'US', 'US-CA', NULL, NULL, ?),
  ('198.51.100.9', 'bob', 2, 'SLC', 'US', 'US-UT', NULL, NULL, ?);`, &sqlitex.ExecOptions{
		Args: []any{now, old},
	}); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()

	if err := ensureSchemaWithMigrations(path); err != nil {
		t.Fatal(err)
	}

	conn, err = sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if got := schemaVersion(t, conn); got != 6 {
		t.Fatalf("version=%d want 6", got)
	}
	if n := countTable(t, conn, "claim_log"); n != 2 {
		t.Fatalf("claim_log=%d want 2", n)
	}
	var names []string
	if err := sqlitex.ExecuteTransient(conn, `SELECT name FROM claim_log ORDER BY time_ms DESC;`, &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			names = append(names, stmt.ColumnText(0))
			return nil
		},
	}); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(names, []string{"alice", "bob"}) {
		t.Fatalf("backfill names=%v", names)
	}
	if !tableExists(t, conn, "chart_events") || !tableExists(t, conn, "holder_snapshot") {
		t.Fatal("v5 ancillary tables missing after v6")
	}
}

func TestMigrateToV6_RollbackOnInjectedFailure(t *testing.T) {
	path := filepath.Join(t.TempDir(), "v6fail.db")
	seedV5(t, path)

	migrateToV6AfterDDL = func(*sqlite.Conn) error {
		return errors.New("injected v6 failure")
	}
	t.Cleanup(func() { migrateToV6AfterDDL = nil })

	if err := ensureSchemaWithMigrations(path); err == nil {
		t.Fatal("expected migration error")
	}

	conn, err := sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if got := schemaVersion(t, conn); got != 5 {
		t.Fatalf("version after rollback=%d want 5", got)
	}
	if tableExists(t, conn, "claim_log") {
		t.Fatal("claim_log should be absent after failed v6")
	}
}

func TestEnsureSchemaIdempotentAtV6(t *testing.T) {
	path := filepath.Join(t.TempDir(), "idem6.db")
	seedV5(t, path)
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadWrite)
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO claims (ip, name, colo, country, region, time_ms)
VALUES ('203.0.113.8', 'cara', 'DEN', 'US', 'US-CO', 1000.0);`, nil); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()

	if err := ensureSchemaWithMigrations(path); err != nil {
		t.Fatal(err)
	}
	conn, err = sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	n1 := countTable(t, conn, "claim_log")
	_ = conn.Close()
	if n1 != 1 {
		t.Fatalf("claim_log after v6=%d want 1", n1)
	}

	if err := ensureSchemaWithMigrations(path); err != nil {
		t.Fatal(err)
	}
	conn, err = sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if got := schemaVersion(t, conn); got != 6 {
		t.Fatalf("version=%d want 6", got)
	}
	if n2 := countTable(t, conn, "claim_log"); n2 != n1 {
		t.Fatalf("idempotent reopen claim_log=%d want %d", n2, n1)
	}
}
