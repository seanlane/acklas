package claims

import (
	"path/filepath"
	"testing"
	"time"

	"sean.lane.sh/api/db"
	"zombiezen.com/go/sqlite/sqlitex"
)

func TestGetRecentClaims_SQLite(t *testing.T) {
	path := filepath.Join(t.TempDir(), "recent.db")
	if err := db.InitSqlite(path); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.CloseSqlite() })

	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	now := time.Now().UnixMilli()
	if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO claim_log (time_ms, ip, name, country, region, colo) VALUES
  (?, '203.0.113.5', 'alice', 'US', 'US-UT', 'SLC'),
  (?, '198.51.100.9', 'bob', 'US', 'US-CA', 'SJC'),
  (?, '2001:db8:abcd::1', 'carol', 'US', 'US-CO', 'DEN'),
  (?, 'not-an-ip', 'dave', 'US', 'US-IL', 'ORD'),
  (?, '192.0.2.1', 'old', 'US', 'US-IL', 'ORD'),
  (?, '203.0.113.5', 'erin', 'US', 'US-UT', 'SLC');`, &sqlitex.ExecOptions{
		Args: []any{
			float64(now - 1_000),
			float64(now - 2_000),
			float64(now - 3_000),
			float64(now - 4_000),
			float64(now - 90_000_000), // >24h ago
			float64(now - 500),
		},
	}); err != nil {
		t.Fatal(err)
	}
	if err := sqlitex.ExecuteTransient(conn, `
INSERT INTO claims (ip, name, asn, colo, country, region, metro, city, time_ms)
VALUES ('203.0.113.99', 'occupancy-only', 1, 'SLC', 'US', 'US-UT', 'x', 'y', ?);`, &sqlitex.ExecOptions{
		Args: []any{float64(now - 100)},
	}); err != nil {
		t.Fatal(err)
	}

	got, err := GetRecentClaims()
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 5 {
		t.Fatalf("len=%d want 5: %#v", len(got), got)
	}
	if got[0].Name != "erin" || got[0].Ip != "203.x.x.x" || got[0].Asn != 0 || got[0].Colo != "SLC" || got[0].Metro != "" || got[0].City != "" {
		t.Fatalf("first %#v", got[0])
	}
	if got[1].Name != "alice" || got[1].Ip != "203.x.x.x" {
		t.Fatalf("alice %#v", got[1])
	}
	if got[2].Name != "bob" || got[2].Ip != "198.x.x.x" {
		t.Fatalf("bob %#v", got[2])
	}
	if got[3].Name != "carol" || got[3].Ip != "2001:db8::" {
		t.Fatalf("carol IPv6 %#v", got[3])
	}
	if got[4].Name != "dave" || got[4].Ip != "not-an-ip" {
		t.Fatalf("dave malformed %#v", got[4])
	}
	for _, c := range got {
		if c.Ip == "203.0.113.5" || c.Ip == "198.51.100.9" {
			t.Fatalf("raw IPv4 leaked: %#v", c)
		}
		if c.Name == "occupancy-only" || c.Name == "old" {
			t.Fatalf("unexpected membership: %#v", c)
		}
		if c.Asn != 0 || c.Metro != "" || c.City != "" {
			t.Fatalf("log recents must zero unused Claim fields: %#v", c)
		}
	}
}
