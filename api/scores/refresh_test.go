package scores

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"sean.lane.sh/api/claims"
	"sean.lane.sh/api/db"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

func TestRefreshIncremental_DeterministicRollup(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)

	// Two territories: alice wins SJC (higher ip_count), bob wins SLC; alice also wins US-CA region.
	if err := e.ApplyBatch(context.Background(), []claims.Claim{
		{Ip: "1.1.1.1", Name: "alice", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 200_000},
		{Ip: "1.1.1.2", Name: "alice", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 210_000},
		{Ip: "1.1.1.3", Name: "bob", Colo: "SLC", Country: "US", Region: "US-UT", TimeMs: 220_000},
	}); err != nil {
		t.Fatal(err)
	}

	data, err := refreshIncrementalOnConn(e.conn)
	if err != nil {
		t.Fatal(err)
	}

	colo := data[claims.ALL_TIME_LABEL][claims.TerritoryLabel("colo")]
	if len(colo) != 2 {
		t.Fatalf("colo winners=%#v", colo)
	}
	// alice score=1 (SJC), bob score=1 (SLC); tie on score → higher ip_count alice first
	if colo[0].Name != "alice" || colo[0].Score != 1 || colo[0].IpCount != 2 {
		t.Fatalf("first colo %#v", colo[0])
	}
	if colo[0].Territories != "SJC" {
		t.Fatalf("alice territories %q", colo[0].Territories)
	}

	// Tie-break name ASC: insert equal stats for carol/dave on different colos via direct scores_all?
	// Region: alice wins US-CA (2), bob wins US-UT (1)
	region := data[claims.ALL_TIME_LABEL][claims.TerritoryLabel("region")]
	if region[0].Name != "alice" || region[0].IpCount != 2 {
		t.Fatalf("region %#v", region)
	}

	// Byte-stable marshal across two runs
	a, _ := json.Marshal(data)
	data2, err := refreshIncrementalOnConn(e.conn)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(data2)
	if string(a) != string(b) {
		t.Fatal("ScoreData not byte-stable")
	}

	// Hour window also populated
	if len(data[claims.HOUR_LABEL]["colo"]) == 0 {
		t.Fatal("expected hour colo scores")
	}
}

func TestRefreshIncremental_TerritorySortAndNameTie(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()

	// Seed scores_all directly for controlled winners (same ip_count/latest → name ASC wins territory).
	err := sqlitex.ExecuteTransient(e.conn, `
INSERT INTO scores_all (name, ttype, territory, ip_count, latest_ms) VALUES
  ('alice', 'colo', 'AAA', 5, 100),
  ('bob', 'colo', 'BBB', 5, 100),
  ('alice', 'colo', 'CCC', 5, 100);`, nil)
	if err != nil {
		t.Fatal(err)
	}

	data, err := refreshIncrementalOnConn(e.conn)
	if err != nil {
		t.Fatal(err)
	}
	colo := data[claims.ALL_TIME_LABEL]["colo"]
	var alice *claims.Score
	for i := range colo {
		if colo[i].Name == "alice" {
			alice = &colo[i]
		}
	}
	if alice == nil || alice.Score != 2 || alice.Territories != "AAA,CCC" {
		t.Fatalf("alice rollup %#v", alice)
	}
}

func TestRefreshIncremental_AtlasRollup(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()

	// Seed winners across allowlisted + non-allowlisted countries and a colo.
	// US is allowlisted → US-CA (region) enters atlas; bare US (country) does not.
	// GT is not allowlisted → GT (country) enters atlas; GT-01 (region) does not.
	err := sqlitex.ExecuteTransient(e.conn, `
INSERT INTO scores_all (name, ttype, territory, ip_count, latest_ms) VALUES
  ('alice', 'region', 'US-CA', 10, 100),
  ('alice', 'country', 'US', 10, 100),
  ('bob', 'country', 'GT', 7, 200),
  ('bob', 'region', 'GT-01', 7, 200),
  ('carol', 'colo', 'SJC', 3, 50),
  ('dave', 'region', 'US-TX', 5, 150),
  ('dave', 'country', 'DE', 4, 160);`, nil)
	if err != nil {
		t.Fatal(err)
	}

	data, err := refreshIncrementalOnConn(e.conn)
	if err != nil {
		t.Fatal(err)
	}

	atlas := data[claims.ALL_TIME_LABEL][claims.TerritoryLabel("atlas")]
	byName := map[string]claims.Score{}
	for _, row := range atlas {
		byName[row.Name] = row
	}

	alice, ok := byName["alice"]
	if !ok || alice.Score != 1 || alice.Territories != "US-CA" || alice.IpCount != 10 {
		t.Fatalf("alice atlas %#v (want US-CA only, score=1, ip=10)", alice)
	}
	bob, ok := byName["bob"]
	if !ok || bob.Score != 1 || bob.Territories != "GT" || bob.IpCount != 7 {
		t.Fatalf("bob atlas %#v (want GT only, score=1, ip=7)", bob)
	}
	if _, ok := byName["carol"]; ok {
		t.Fatalf("colo winner carol must not appear in atlas: %#v", byName["carol"])
	}
	dave, ok := byName["dave"]
	if !ok || dave.Score != 2 || dave.Territories != "DE,US-TX" || dave.IpCount != 9 {
		t.Fatalf("dave atlas %#v (want DE+US-TX, score=2, ip=9)", dave)
	}

	// Tie-break: dave score=2 first; alice/bob score=1 → higher ip_count alice before bob.
	if atlas[0].Name != "dave" {
		t.Fatalf("atlas[0]=%#v want dave", atlas[0])
	}
	if atlas[1].Name != "alice" || atlas[2].Name != "bob" {
		t.Fatalf("atlas order after dave: %#v %#v", atlas[1], atlas[2])
	}

	// Empty slice present for every window when no winners (hour has none here).
	for _, win := range []claims.TimeLabel{
		claims.HOUR_LABEL, claims.DAY_LABEL, claims.WEEK_LABEL, claims.MONTH_LABEL, claims.ALL_TIME_LABEL,
	} {
		if _, ok := data[win][claims.TerritoryLabel("atlas")]; !ok {
			t.Fatalf("missing scores[%s].atlas", win)
		}
	}
}

func TestRefreshIncremental_ExplainUsesRankIndex(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	plan, err := ExplainLooseIndexScan(e.conn, "scores_all")
	if err != nil {
		t.Fatal(err)
	}
	lower := strings.ToLower(plan)
	if !strings.Contains(lower, "scores_all_rank") && !strings.Contains(lower, "using index") {
		t.Fatalf("expected rank index seek in plan, got:\n%s", plan)
	}
	if strings.Contains(lower, "scan table scores_all") && !strings.Contains(lower, "using index") {
		t.Fatalf("naive table scan:\n%s", plan)
	}
}

func TestRefreshIncremental_PointInTimeAcrossWindows(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pit.db")
	if err := db.InitSqlite(path); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.CloseSqlite() })
	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	e := NewEngine(conn, Config{})
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)

	if err := e.ApplyBatch(context.Background(), []claims.Claim{
		{Ip: "1.1.1.1", Name: "alice", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 200_000},
	}); err != nil {
		t.Fatal(err)
	}

	side, err := sqlite.OpenConn(path, sqlite.OpenReadWrite)
	if err != nil {
		t.Fatal(err)
	}
	defer side.Close()
	if err := sqlitex.ExecuteTransient(side, `PRAGMA busy_timeout=5000;`, nil); err != nil {
		t.Fatal(err)
	}

	refreshBetweenWalks = func(next refreshSource) {
		if next.table != "scores_day" {
			return
		}
		// Flip day-window winner after hour walk; snapshot must still show alice.
		if err := sqlitex.ExecuteTransient(side, `
UPDATE scores_day SET name='bob', ip_count=99, latest_ms=999999
WHERE ttype='colo' AND territory='SJC';`, nil); err != nil {
			t.Errorf("interleaved write: %v", err)
		}
	}
	t.Cleanup(func() { refreshBetweenWalks = nil })

	data, err := refreshIncrementalOnConn(e.conn)
	if err != nil {
		t.Fatal(err)
	}
	day := data[claims.DAY_LABEL]["colo"]
	if len(day) == 0 || day[0].Name != "alice" {
		t.Fatalf("day colo want alice from snapshot, got %#v", day)
	}
	hour := data[claims.HOUR_LABEL]["colo"]
	if len(hour) == 0 || hour[0].Name != "alice" {
		t.Fatalf("hour colo %#v", hour)
	}
}

func TestRefreshIncremental_WalkFailureLeavesConnReusable(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()

	refreshWalkInjectErr = func(table string) error {
		if table == "scores_week" {
			return errors.New("injected walk failure")
		}
		return nil
	}
	t.Cleanup(func() { refreshWalkInjectErr = nil })

	_, err := refreshIncrementalOnConn(e.conn)
	if err == nil || !strings.Contains(err.Error(), "injected walk failure") {
		t.Fatalf("want injected error, got %v", err)
	}

	// Connection must accept a new transaction (no leftover open tx).
	if err := sqlitex.ExecuteTransient(e.conn, `BEGIN IMMEDIATE;`, nil); err != nil {
		t.Fatalf("conn not reusable after failed refresh: %v", err)
	}
	if err := sqlitex.ExecuteTransient(e.conn, `ROLLBACK;`, nil); err != nil {
		t.Fatal(err)
	}

	refreshWalkInjectErr = nil
	if _, err := refreshIncrementalOnConn(e.conn); err != nil {
		t.Fatalf("refresh after recovery: %v", err)
	}
}

func TestRefreshIncrementalWithWinners_MatchesListTerritoryWinners(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)

	if err := e.ApplyBatch(context.Background(), []claims.Claim{
		{Ip: "1.1.1.1", Name: "alice", Colo: "SJC", Country: "US", Region: "US-CA", TimeMs: 200_000},
		{Ip: "1.1.1.2", Name: "bob", Colo: "SLC", Country: "US", Region: "US-UT", TimeMs: 210_000},
		{Ip: "1.1.1.3", Name: "carol", Colo: "EWR", Country: "GT", Region: "GT-01", TimeMs: 220_000},
	}); err != nil {
		t.Fatal(err)
	}

	data, got, err := refreshIncrementalWithWinnersOnConn(e.conn)
	if err != nil {
		t.Fatal(err)
	}
	want, err := ListTerritoryWinnersOnConn(e.conn)
	if err != nil {
		t.Fatal(err)
	}
	if winnerSet(got) != winnerSet(want) {
		t.Fatalf("reused winners=%v sql walk=%v", winnerSet(got), winnerSet(want))
	}
	for _, w := range got {
		if w.Ttype == "atlas" {
			t.Fatalf("atlas row in flip winners: %#v", w)
		}
	}
	atlas := data[claims.ALL_TIME_LABEL][claims.TerritoryLabel("atlas")]
	if len(atlas) == 0 {
		t.Fatal("atlas ScoreData grain missing")
	}
	raw, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	var decoded claims.ScoreData
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded[claims.ALL_TIME_LABEL]["colo"]) == 0 || len(decoded[claims.ALL_TIME_LABEL]["region"]) == 0 || len(decoded[claims.ALL_TIME_LABEL]["country"]) == 0 {
		t.Fatalf("score shape %#v", decoded[claims.ALL_TIME_LABEL])
	}
}

func winnerSet(rows []WindowTerritoryWinner) string {
	keys := make([]string, 0, len(rows))
	for _, w := range rows {
		keys = append(keys, w.Window+"\x00"+w.Ttype+"\x00"+w.Territory+"\x00"+w.Name)
	}
	sort.Strings(keys)
	return strings.Join(keys, "\n")
}
