package db

import (
	"log"

	"github.com/cockroachdb/errors"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

var sqlPool *sqlitex.Pool
var sqlitePath string

func openConnFunc(conn *sqlite.Conn) error {
	// Pool is read-only (W1). Migrations use a private conn; Engine uses OpenWriteConn.
	if err := sqlitex.ExecuteTransient(conn, `PRAGMA journal_mode=WAL;`, nil); err != nil {
		conn.Close()
		return errors.Wrap(err, "set journal_mode WAL")
	}
	if err := sqlitex.ExecuteTransient(conn, `PRAGMA synchronous=NORMAL;`, nil); err != nil {
		conn.Close()
		return errors.Wrap(err, "set synchronous NORMAL")
	}
	if err := sqlitex.ExecuteTransient(conn, `PRAGMA foreign_keys=ON;`, nil); err != nil {
		conn.Close()
		return errors.Wrap(err, "set foreign_keys ON")
	}
	if err := sqlitex.ExecuteTransient(conn, `PRAGMA query_only=ON;`, nil); err != nil {
		conn.Close()
		return errors.Wrap(err, "set query_only ON")
	}
	return nil
}

// configureWriteConn applies the dedicated writer pragmas (api/AGENTS.md W1).
func configureWriteConn(conn *sqlite.Conn) error {
	if err := sqlitex.ExecuteTransient(conn, `PRAGMA journal_mode=WAL;`, nil); err != nil {
		return errors.Wrap(err, "set journal_mode WAL")
	}
	if err := sqlitex.ExecuteTransient(conn, `PRAGMA synchronous=NORMAL;`, nil); err != nil {
		return errors.Wrap(err, "set synchronous NORMAL")
	}
	if err := sqlitex.ExecuteTransient(conn, `PRAGMA foreign_keys=ON;`, nil); err != nil {
		return errors.Wrap(err, "set foreign_keys ON")
	}
	if err := sqlitex.ExecuteTransient(conn, `PRAGMA busy_timeout=5000;`, nil); err != nil {
		return errors.Wrap(err, "set busy_timeout 5000")
	}
	return nil
}

// OpenWriteConn opens a dedicated write connection outside the pool for the scores Engine (W1).
func OpenWriteConn(dbPath string) (*sqlite.Conn, error) {
	conn, err := sqlite.OpenConn(dbPath, sqlite.OpenReadWrite|sqlite.OpenCreate)
	if err != nil {
		return nil, errors.Wrap(err, "open write conn")
	}
	if err := configureWriteConn(conn); err != nil {
		_ = conn.Close()
		return nil, err
	}
	return conn, nil
}

func InitSqlite(dbPath string) error {
	// Check for migrations
	if err := ensureSchemaWithMigrations(dbPath); err != nil {
		return errors.Wrap(err, "ensure schema with migrations")
	}

	sqlitePath = dbPath
	var err error
	sqlPool, err = sqlitex.NewPool(dbPath, sqlitex.PoolOptions{PoolSize: 10, PrepareConn: openConnFunc})
	if err != nil {
		log.Fatal(err)
	}
	return errors.Wrap(err, "init sqlite pool")
}

// OpenPublisherWriteConn opens a short-lived write conn for snapshot ancillary
// tables (chart_events / holder_snapshot). Distinct from the Engine writer (W1).
func OpenPublisherWriteConn() (*sqlite.Conn, error) {
	if sqlitePath == "" {
		return nil, errors.New("sqlite path unset; InitSqlite first")
	}
	return OpenWriteConn(sqlitePath)
}

func CloseSqlite() error {
	return errors.Wrap(sqlPool.Close(), "close sqlite pool")
}

func GetSqlitePool() *sqlitex.Pool {
	if sqlPool == nil {
		panic("SQLite DB not initialized")
	}
	return sqlPool
}
