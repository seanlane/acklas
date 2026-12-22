package events

import (
	"path/filepath"
	"testing"

	"sean.lane.sh/api/db"
)

func TestRerouteAndFlipRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ev.db")
	if err := db.InitSqlite(path); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.CloseSqlite() })

	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	now := int64(1_700_000_000_000)
	if err := InsertReroute(conn, float64(now-500), "203.0.113.9", "sean", "DEN", "SLC", "US", "US-UT"); err != nil {
		t.Fatal(err)
	}
	if err := RecordFlips(conn, now-10_000, []TerritoryWinner{
		{Window: "month", Ttype: "country", Territory: "US", Name: "alice"},
	}); err != nil {
		t.Fatal(err)
	}
	if err := RecordFlips(conn, now, []TerritoryWinner{
		{Window: "month", Ttype: "country", Territory: "US", Name: "bob"},
	}); err != nil {
		t.Fatal(err)
	}

	got, err := PruneAndLoadOnConn(conn, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("events=%d %#v", len(got), got)
	}
	if got[0].Kind != kindFlip || got[0].From != "alice" || got[0].To != "bob" || got[0].ID != "US" {
		t.Fatalf("flip %#v", got[0])
	}
	if got[1].Kind != kindReroute || got[1].FromColo != "DEN" || got[1].ToColo != "SLC" || got[1].IP != "203.x.x.x" {
		t.Fatalf("reroute %#v", got[1])
	}
}

func TestPruneAndLoad_DropsFlipsExplainedByReroute(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ev-rr.db")
	if err := db.InitSqlite(path); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.CloseSqlite() })
	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	now := int64(1_700_000_000_000)
	if err := InsertReroute(conn, float64(now-100), "203.0.113.9", "bob", "DFW", "PHX", "US", "US-UT"); err != nil {
		t.Fatal(err)
	}
	if err := RecordFlips(conn, now-20_000, []TerritoryWinner{
		{Window: "month", Ttype: "colo", Territory: "DFW", Name: "alice"},
		{Window: "month", Ttype: "colo", Territory: "PHX", Name: "alice"},
		{Window: "month", Ttype: "country", Territory: "US", Name: "alice"},
		{Window: "month", Ttype: "country", Territory: "CA", Name: "alice"},
	}); err != nil {
		t.Fatal(err)
	}
	if err := RecordFlips(conn, now, []TerritoryWinner{
		// Leave-colo reshuffle — suppress.
		{Window: "month", Ttype: "colo", Territory: "DFW", Name: "probe"},
		// Real gains for the reroute name — keep.
		{Window: "month", Ttype: "colo", Territory: "PHX", Name: "bob"},
		{Window: "month", Ttype: "country", Territory: "US", Name: "bob"},
		{Window: "month", Ttype: "country", Territory: "CA", Name: "bob"},
	}); err != nil {
		t.Fatal(err)
	}

	got, err := PruneAndLoadOnConn(conn, now)
	if err != nil {
		t.Fatal(err)
	}
	var flips, reroutes int
	kept := map[string]bool{}
	for _, e := range got {
		switch e.Kind {
		case kindFlip:
			flips++
			if e.ID == "DFW" {
				t.Fatalf("from_colo flip should be suppressed: %#v", e)
			}
			kept[e.ID] = true
		case kindReroute:
			reroutes++
		}
	}
	if reroutes != 1 {
		t.Fatalf("reroutes=%d got %#v", reroutes, got)
	}
	for _, id := range []string{"PHX", "US", "CA"} {
		if !kept[id] {
			t.Fatalf("missing kept flip %s in %#v", id, got)
		}
	}
	if flips != 3 {
		t.Fatalf("flips=%d want 3 got %#v", flips, got)
	}
}

func TestInsertReroute_NoOpSameOrEmpty(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ev2.db")
	if err := db.InitSqlite(path); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.CloseSqlite() })
	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := InsertReroute(conn, 1, "1.1.1.1", "a", "DEN", "DEN", "US", ""); err != nil {
		t.Fatal(err)
	}
	if err := InsertReroute(conn, 1, "1.1.1.1", "a", "", "SLC", "US", ""); err != nil {
		t.Fatal(err)
	}
	got, err := PruneAndLoadOnConn(conn, 86_400_000)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 0 {
		t.Fatalf("want 0 got %#v", got)
	}
}
