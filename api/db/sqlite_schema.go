package db

import (
	"fmt"
	"time"

	"github.com/cockroachdb/errors"
	"sean.lane.sh/api/scores/reference"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

// Latest schema version we support
const latestSchemaVersion = 6

var versionFuncMap = map[int64]func(*sqlite.Conn) error{
	1: migrateToV1,
	2: migrateToV2,
	3: migrateToV3,
	4: migrateToV4,
	5: migrateToV5,
	6: migrateToV6,
}

// migrateToV4AfterNormalize is a test hook invoked after claims NULLIF and before
// derived-row cleanup. Non-nil error aborts the migration (tx rolls back to v3).
var migrateToV4AfterNormalize func(*sqlite.Conn) error

// migrateToV6AfterDDL is a test hook invoked after claim_log DDL and before
// occupancy backfill. Non-nil error aborts the migration (tx rolls back to v5).
var migrateToV6AfterDDL func(*sqlite.Conn) error

// migrateNowMs is the wall clock used by migrateToV3 watermark init (overridable in tests).
var migrateNowMs = func() int64 { return time.Now().UnixMilli() }

// Window durations (ms) and bucket sizes.
const (
	windowHourMs  = 3_600_000
	windowDayMs   = 86_400_000
	windowWeekMs  = 7 * 86_400_000
	windowMonthMs = 30 * 86_400_000

	bucketMinuteS = 60_000
	bucketHourS   = 3_600_000
	bucketDayS    = 86_400_000
)

type windowSpec struct {
	name   string
	wMs    int64
	bucket int64 // S_W for membership / watermark
	table  string
}

var windowSpecs = []windowSpec{
	{name: "hour", wMs: windowHourMs, bucket: bucketMinuteS, table: "scores_hour"},
	{name: "day", wMs: windowDayMs, bucket: bucketHourS, table: "scores_day"},
	{name: "week", wMs: windowWeekMs, bucket: bucketDayS, table: "scores_week"},
	{name: "month", wMs: windowMonthMs, bucket: bucketDayS, table: "scores_month"},
}

func ensureSchemaWithMigrations(dbFile string) error {
	conn, err := sqlite.OpenConn(dbFile, sqlite.OpenReadWrite|sqlite.OpenCreate)
	if err != nil {
		return errors.Wrap(err, "open database")
	}
	defer conn.Close()

	// Wrap in transaction for atomic schema migration
	if err := sqlitex.ExecuteTransient(conn, "BEGIN IMMEDIATE;", nil); err != nil {
		return err
	}
	defer func() {
		_ = sqlitex.ExecuteTransient(conn, "ROLLBACK;", nil)
	}()

	// Create schema_version table if it doesn't exist
	if err := sqlitex.ExecuteTransient(conn, `CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);`, nil); err != nil {
		return fmt.Errorf("create schema_version table: %w", err)
	}

	// Read current version
	var currentVersion int64 = 0
	err = sqlitex.ExecuteTransient(conn, "SELECT version FROM schema_version LIMIT 1;", &sqlitex.ExecOptions{
		ResultFunc: func(stmt *sqlite.Stmt) error {
			currentVersion = stmt.ColumnInt64(0)
			return nil
		},
	})
	if err != nil {
		return errors.Wrap(err, "read schema_version")
	}

	// Check if we need to migrate
	if currentVersion > latestSchemaVersion {
		return errors.Newf("schema version is newer than latest supported version (%d > %d)", currentVersion, latestSchemaVersion)
	}

	// Run migrations
	for currentVersion < latestSchemaVersion {
		// Check if we have a migration function to go to the next version
		migrateFunc := versionFuncMap[currentVersion+1]
		if migrateFunc == nil {
			return errors.Newf("no migration function for version %d to go to version %d", currentVersion, currentVersion+1)
		}

		// Run migration function
		if err := migrateFunc(conn); err != nil {
			return errors.Wrapf(err, "migrate to version %d", currentVersion+1)
		}
		currentVersion++
	}

	// Update version
	if err := sqlitex.ExecuteTransient(conn, "DELETE FROM schema_version;", nil); err != nil {
		return errors.Wrap(err, "delete old version")
	}
	if err := sqlitex.ExecuteTransient(conn,
		"INSERT INTO schema_version (version) VALUES (?);", &sqlitex.ExecOptions{Args: []any{currentVersion}},
	); err != nil {
		return errors.Wrap(err, "insert new version")
	}

	// All good, commit transaction
	if err := sqlitex.ExecuteTransient(conn, "COMMIT;", nil); err != nil {
		return errors.Wrap(err, "commit transaction")
	}
	return nil
}

// V1 migration: create claims table with constraints and indexes
func migrateToV1(conn *sqlite.Conn) error {
	// Create table with NOT NULLs, primary key
	if err := sqlitex.ExecuteTransient(conn, `
        CREATE TABLE IF NOT EXISTS claims (
            ip TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            asn INTEGER,
            colo TEXT,
            country TEXT,
            region TEXT,
            metro TEXT,
            city TEXT,
            time_ms REAL DEFAULT(UNIXEPOCH('subsec')) NOT NULL
        );`, nil); err != nil {
		return errors.Wrap(err, "create claims table")
	}

	if err := sqlitex.ExecuteTransient(conn, `
        CREATE INDEX IF NOT EXISTS claims_time_ms_desc 
		ON claims(time_ms DESC);`, nil); err != nil {
		return errors.Wrap(err, "create claims_time_ms_desc index")
	}
	return nil
}

// V2 migration: claim dim indexes + scores_all + one-shot backfill.
func migrateToV2(conn *sqlite.Conn) error {
	for _, sql := range []string{
		`CREATE INDEX IF NOT EXISTS claims_name_colo ON claims(name, colo, time_ms);`,
		`CREATE INDEX IF NOT EXISTS claims_name_country ON claims(name, country, time_ms);`,
		`CREATE INDEX IF NOT EXISTS claims_name_region ON claims(name, region, time_ms);`,
		`CREATE TABLE IF NOT EXISTS scores_all (
			name TEXT NOT NULL,
			ttype TEXT NOT NULL CHECK (ttype IN ('colo','region','country')),
			territory TEXT NOT NULL,
			ip_count INTEGER NOT NULL,
			latest_ms REAL NOT NULL,
			PRIMARY KEY (name, ttype, territory)
		) WITHOUT ROWID;`,
		`CREATE INDEX IF NOT EXISTS scores_all_rank
			ON scores_all(ttype, territory, ip_count DESC, latest_ms DESC, name);`,
	} {
		if err := sqlitex.ExecuteTransient(conn, sql, nil); err != nil {
			return errors.Wrap(err, "migrateToV2 DDL")
		}
	}

	// Backfill once per non-NULL dimension (same migration tx).
	for _, dim := range []string{"colo", "region", "country"} {
		sql := fmt.Sprintf(`
INSERT INTO scores_all (name, ttype, territory, ip_count, latest_ms)
SELECT name, '%[1]s', %[1]s, COUNT(1), MAX(time_ms)
FROM claims WHERE %[1]s IS NOT NULL
GROUP BY name, %[1]s;`, dim)
		if err := sqlitex.ExecuteTransient(conn, sql, nil); err != nil {
			return errors.Wrapf(err, "backfill scores_all for %s", dim)
		}
	}
	return nil
}

// V3 migration: window scores + tier buckets + sweep_state + backfill.
func migrateToV3(conn *sqlite.Conn) error {
	scoresDDL := func(table, index string) []string {
		return []string{
			fmt.Sprintf(`CREATE TABLE IF NOT EXISTS %s (
				name TEXT NOT NULL,
				ttype TEXT NOT NULL CHECK (ttype IN ('colo','region','country')),
				territory TEXT NOT NULL,
				ip_count INTEGER NOT NULL,
				latest_ms REAL NOT NULL,
				PRIMARY KEY (name, ttype, territory)
			) WITHOUT ROWID;`, table),
			fmt.Sprintf(`CREATE INDEX IF NOT EXISTS %s
				ON %s(ttype, territory, ip_count DESC, latest_ms DESC, name);`, index, table),
		}
	}
	bucketDDL := func(table, index string) []string {
		return []string{
			fmt.Sprintf(`CREATE TABLE IF NOT EXISTS %s (
				name TEXT NOT NULL,
				ttype TEXT NOT NULL,
				territory TEXT NOT NULL,
				bucket INTEGER NOT NULL,
				ip_count INTEGER NOT NULL,
				max_ms REAL NOT NULL,
				PRIMARY KEY (name, ttype, territory, bucket)
			) WITHOUT ROWID;`, table),
			fmt.Sprintf(`CREATE INDEX IF NOT EXISTS %s ON %s(bucket);`, index, table),
		}
	}

	var ddl []string
	for _, w := range windowSpecs {
		ddl = append(ddl, scoresDDL(w.table, w.table+"_rank")...)
	}
	ddl = append(ddl, bucketDDL("bucket_minute", "bucket_minute_by_bucket")...)
	ddl = append(ddl, bucketDDL("bucket_hour", "bucket_hour_by_bucket")...)
	ddl = append(ddl, bucketDDL("bucket_day", "bucket_day_by_bucket")...)
	ddl = append(ddl, `
CREATE TABLE IF NOT EXISTS sweep_state (
	window_name TEXT PRIMARY KEY CHECK (window_name IN ('hour','day','week','month')),
	watermark INTEGER NOT NULL
);`)

	for _, sql := range ddl {
		if err := sqlitex.ExecuteTransient(conn, sql, nil); err != nil {
			return errors.Wrap(err, "migrateToV3 DDL")
		}
	}

	nowMs := migrateNowMs()
	watermarks := map[string]int64{}
	for _, w := range windowSpecs {
		wm := reference.FloorDiv(nowMs-w.wMs, w.bucket)
		watermarks[w.name] = wm
		if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO sweep_state (window_name, watermark) VALUES (?, ?);`, &sqlitex.ExecOptions{
			Args: []any{w.name, wm},
		}); err != nil {
			return errors.Wrapf(err, "init sweep_state %s", w.name)
		}
	}

	dims := []string{"colo", "region", "country"}

	// scores_<W>: claims with bucket_W(t) > watermark[W] (own watermark).
	for _, w := range windowSpecs {
		wm := watermarks[w.name]
		for _, dim := range dims {
			sql := fmt.Sprintf(`
INSERT INTO %[1]s (name, ttype, territory, ip_count, latest_ms)
SELECT name, '%[2]s', %[2]s, COUNT(1), MAX(time_ms)
FROM claims
WHERE %[2]s IS NOT NULL
  AND CAST(time_ms / %[3]d AS INTEGER) > %[4]d
GROUP BY name, %[2]s;`, w.table, dim, w.bucket, wm)
			if err := sqlitex.ExecuteTransient(conn, sql, nil); err != nil {
				return errors.Wrapf(err, "backfill %s/%s", w.table, dim)
			}
		}
	}

	// Tier buckets use deletion watermarks: minute←hour, hour←day, day←month.
	type bucketBackfill struct {
		table string
		s     int64
		wmKey string
	}
	for _, b := range []bucketBackfill{
		{"bucket_minute", bucketMinuteS, "hour"},
		{"bucket_hour", bucketHourS, "day"},
		{"bucket_day", bucketDayS, "month"},
	} {
		wm := watermarks[b.wmKey]
		for _, dim := range dims {
			sql := fmt.Sprintf(`
INSERT INTO %[1]s (name, ttype, territory, bucket, ip_count, max_ms)
SELECT name, '%[2]s', %[2]s, CAST(time_ms / %[3]d AS INTEGER), COUNT(1), MAX(time_ms)
FROM claims
WHERE %[2]s IS NOT NULL
  AND CAST(time_ms / %[3]d AS INTEGER) > %[4]d
GROUP BY name, %[2]s, CAST(time_ms / %[3]d AS INTEGER);`, b.table, dim, b.s, wm)
			if err := sqlitex.ExecuteTransient(conn, sql, nil); err != nil {
				return errors.Wrapf(err, "backfill %s/%s", b.table, dim)
			}
		}
	}

	return nil
}

// migrateToV4 normalizes empty-string claim dimensions to NULL and deletes
// territory=” rows from derived tables (A3 / sqlite3 .import asymmetry).
// Does not rebuild aggregates or reset sweep_state.
func migrateToV4(conn *sqlite.Conn) error {
	if err := sqlitex.ExecuteTransient(conn, `
UPDATE claims SET
  colo = NULLIF(colo, ''),
  country = NULLIF(country, ''),
  region = NULLIF(region, ''),
  metro = NULLIF(metro, ''),
  city = NULLIF(city, ''),
  asn = NULLIF(asn, '');`, nil); err != nil {
		return errors.Wrap(err, "normalize empty claim dimensions")
	}
	if migrateToV4AfterNormalize != nil {
		if err := migrateToV4AfterNormalize(conn); err != nil {
			return err
		}
	}
	for _, table := range []string{
		"scores_all", "scores_hour", "scores_day", "scores_week", "scores_month",
		"bucket_minute", "bucket_hour", "bucket_day",
	} {
		if err := sqlitex.ExecuteTransient(conn, `DELETE FROM `+table+` WHERE territory = '';`, nil); err != nil {
			return errors.Wrapf(err, "delete empty-territory rows from %s", table)
		}
	}
	return nil
}

// migrateToV5 adds chart feed event storage (events / flips / reroutes).
func migrateToV5(conn *sqlite.Conn) error {
	ddl := []string{
		`CREATE TABLE IF NOT EXISTS chart_events (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			kind TEXT NOT NULL CHECK (kind IN ('flip', 'reroute')),
			time_ms REAL NOT NULL,
			window TEXT,
			ttype TEXT,
			territory TEXT,
			from_name TEXT,
			to_name TEXT,
			ip TEXT,
			name TEXT,
			from_colo TEXT,
			to_colo TEXT,
			country TEXT,
			region TEXT,
			colo TEXT
		);`,
		`CREATE INDEX IF NOT EXISTS chart_events_time_ms ON chart_events(time_ms DESC);`,
		`CREATE TABLE IF NOT EXISTS holder_snapshot (
			window TEXT NOT NULL,
			ttype TEXT NOT NULL,
			territory TEXT NOT NULL,
			name TEXT NOT NULL,
			PRIMARY KEY (window, ttype, territory)
		);`,
	}
	for _, sql := range ddl {
		if err := sqlitex.ExecuteTransient(conn, sql, nil); err != nil {
			return errors.Wrap(err, "migrateToV5 DDL")
		}
	}
	return nil
}

// migrateToV6 adds claim_log, the 24h applied-claim recents tape.
// id is INTEGER PRIMARY KEY without AUTOINCREMENT. Backfill copies current
// occupancy, including rows older than 24h.
func migrateToV6(conn *sqlite.Conn) error {
	ddl := []string{
		`CREATE TABLE claim_log (
			id INTEGER PRIMARY KEY,
			time_ms REAL NOT NULL,
			ip TEXT NOT NULL,
			name TEXT NOT NULL,
			country TEXT,
			region TEXT,
			colo TEXT
		);`,
		`CREATE INDEX claim_log_time_ms ON claim_log(time_ms DESC);`,
		`CREATE INDEX claim_log_name ON claim_log(name);`,
		`CREATE INDEX claim_log_ip ON claim_log(ip);`,
	}
	for _, sql := range ddl {
		if err := sqlitex.ExecuteTransient(conn, sql, nil); err != nil {
			return errors.Wrap(err, "migrateToV6 DDL")
		}
	}
	if migrateToV6AfterDDL != nil {
		if err := migrateToV6AfterDDL(conn); err != nil {
			return err
		}
	}
	if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO claim_log (time_ms, ip, name, country, region, colo)
SELECT time_ms, ip, name, country, region, colo FROM claims;`, nil); err != nil {
		return errors.Wrap(err, "migrateToV6 backfill")
	}
	return nil
}
