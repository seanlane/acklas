package routes

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"sean.lane.sh/api/db"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

func init() {
	gin.SetMode(gin.TestMode)
}

func setupAggregateDB(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "agg.db")
	if err := db.InitSqlite(path); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.CloseSqlite() })
	return path
}

func seedScores(t *testing.T, path string, table string, rows [][5]any) {
	t.Helper()
	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	for _, r := range rows {
		sql := fmt.Sprintf(`
INSERT INTO %s (name, ttype, territory, ip_count, latest_ms) VALUES (?, ?, ?, ?, ?);`, table)
		if err := sqlitex.ExecuteTransient(conn, sql, &sqlitex.ExecOptions{
			Args: []any{r[0], r[1], r[2], r[3], r[4]},
		}); err != nil {
			t.Fatal(err)
		}
	}
}

func newAggregateRouter() *gin.Engine {
	r := gin.New()
	r.GET("/territory/:ttype/:id/scores", GetTerritoryScores)
	r.GET("/faction/ranks", GetFactionRanks)
	r.GET("/user/ranks", GetFactionRanks) // compat alias
	return r
}

func TestTerritoryScores_FiveTimeMappings(t *testing.T) {
	path := setupAggregateDB(t)
	for _, table := range []string{"scores_hour", "scores_day", "scores_week", "scores_month", "scores_all"} {
		seedScores(t, path, table, [][5]any{
			{"alice", "colo", "SLC", int64(3), float64(100)},
			{"bob", "colo", "SLC", int64(1), float64(50)},
		})
	}
	router := newAggregateRouter()
	for _, timeParam := range []string{"hourly", "daily", "weekly", "monthly", "all-time"} {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/territory/colo/SLC/scores?time="+url.QueryEscape(timeParam), nil)
		router.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("time=%s status=%d body=%s", timeParam, w.Code, w.Body.String())
		}
		var resp TerritoryScoresResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
		if len(resp.Rows) != 2 || resp.Rows[0].Name != "alice" || resp.Rows[0].Rank != 1 {
			t.Fatalf("time=%s unexpected rows %#v", timeParam, resp.Rows)
		}
		if resp.TotalIPCount != 4 {
			t.Fatalf("time=%s total_ip_count=%d", timeParam, resp.TotalIPCount)
		}
		if resp.Truncated {
			t.Fatalf("time=%s unexpected truncated", timeParam)
		}
		if got := w.Header().Get("Access-Control-Allow-Origin"); got != "*" {
			t.Fatalf("CORS %q", got)
		}
		if got := w.Header().Get("Cache-Control"); got != cacheSuccess {
			t.Fatalf("cache %q", got)
		}
	}
}

func TestTerritoryScores_InvalidInputs(t *testing.T) {
	_ = setupAggregateDB(t)
	router := newAggregateRouter()
	cases := []struct {
		path string
	}{
		{"/territory/bogus/SLC/scores?time=weekly"},
		{"/territory/colo/SLC/scores?time=bogus"},
		{"/territory/colo/SLC/scores"},
	}
	for _, tc := range cases {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, tc.path, nil)
		router.ServeHTTP(w, req)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("%s status=%d", tc.path, w.Code)
		}
		if got := w.Header().Get("Access-Control-Allow-Origin"); got != "*" {
			t.Fatalf("CORS missing on error for %s", tc.path)
		}
		if got := w.Header().Get("Cache-Control"); got != cacheNoStore {
			t.Fatalf("want no-store for %s got %q", tc.path, got)
		}
	}
}

func TestTerritoryScores_EncodedIDAndTieBreak(t *testing.T) {
	path := setupAggregateDB(t)
	// Tied count/timestamp → name ASC (charlie before delta).
	seedScores(t, path, "scores_week", [][5]any{
		{"delta", "region", "US-CA", int64(5), float64(200)},
		{"charlie", "region", "US-CA", int64(5), float64(200)},
		{"alpha", "region", "US-CA", int64(10), float64(100)},
	})
	router := newAggregateRouter()
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/territory/region/"+url.PathEscape("US-CA")+"/scores?time=weekly", nil)
	router.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var resp TerritoryScoresResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Rows) != 3 {
		t.Fatalf("rows=%d", len(resp.Rows))
	}
	if resp.Rows[0].Name != "alpha" || resp.Rows[0].Rank != 1 {
		t.Fatalf("row0 %#v", resp.Rows[0])
	}
	if resp.Rows[1].Name != "charlie" || resp.Rows[1].Rank != 2 {
		t.Fatalf("tie-break name ASC failed: %#v", resp.Rows[1])
	}
	if resp.Rows[2].Name != "delta" || resp.Rows[2].Rank != 3 {
		t.Fatalf("row2 %#v", resp.Rows[2])
	}
}

func TestTerritoryScores_EmptyAndTruncation(t *testing.T) {
	path := setupAggregateDB(t)
	router := newAggregateRouter()

	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/territory/colo/ZZZ/scores?time=all-time", nil)
	router.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("empty status=%d", w.Code)
	}
	var empty TerritoryScoresResponse
	if err := json.Unmarshal(w.Body.Bytes(), &empty); err != nil {
		t.Fatal(err)
	}
	if len(empty.Rows) != 0 || empty.TotalIPCount != 0 || empty.Truncated {
		t.Fatalf("empty %#v", empty)
	}

	var bulk [][5]any
	for i := 0; i < 505; i++ {
		bulk = append(bulk, [5]any{fmt.Sprintf("n%04d", i), "colo", "DEN", int64(505 - i), float64(i)})
	}
	seedScores(t, path, "scores_all", bulk)

	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/territory/colo/DEN/scores?time=all-time", nil)
	router.ServeHTTP(w, req)
	var trunc TerritoryScoresResponse
	if err := json.Unmarshal(w.Body.Bytes(), &trunc); err != nil {
		t.Fatal(err)
	}
	if len(trunc.Rows) != 500 || !trunc.Truncated {
		t.Fatalf("trunc rows=%d truncated=%v", len(trunc.Rows), trunc.Truncated)
	}
	var wantTotal int64
	for i := 0; i < 505; i++ {
		wantTotal += int64(505 - i)
	}
	if trunc.TotalIPCount != wantTotal {
		t.Fatalf("total_ip_count=%d want %d (pre-limit)", trunc.TotalIPCount, wantTotal)
	}
}

func TestFactionRanks_ChallengerAndMargin(t *testing.T) {
	path := setupAggregateDB(t)
	seedScores(t, path, "scores_week", [][5]any{
		// US: alice #1 (10), bob #2 (7) → margin +3, challenger bob; territory total 17
		{"alice", "country", "US", int64(10), float64(100)},
		{"bob", "country", "US", int64(7), float64(50)},
		// CA: alice sole holder → no challenger/margin
		{"alice", "country", "CA", int64(4), float64(10)},
		// MX: alice #2 behind carol → margin −5, challenger carol
		{"carol", "country", "MX", int64(9), float64(20)},
		{"alice", "country", "MX", int64(4), float64(15)},
	})
	router := newAggregateRouter()
	q := url.Values{"name": {"alice"}, "time": {"weekly"}}
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/faction/ranks?"+q.Encode(), nil)
	router.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var resp FactionRanksResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	byTerr := map[string]FactionRankRow{}
	for _, r := range resp.Rows {
		byTerr[r.Territory] = r
	}
	us := byTerr["US"]
	if us.Rank != 1 || us.Challenger != "bob" || us.Margin == nil || *us.Margin != 3 {
		t.Fatalf("US hold %#v", us)
	}
	if us.TerritoryIPCount != 17 {
		t.Fatalf("US territory_ip_count=%d", us.TerritoryIPCount)
	}
	ca := byTerr["CA"]
	if ca.Rank != 1 || ca.Challenger != "" || ca.Margin != nil {
		t.Fatalf("CA sole %#v", ca)
	}
	if ca.TerritoryIPCount != 4 {
		t.Fatalf("CA territory_ip_count=%d", ca.TerritoryIPCount)
	}
	mx := byTerr["MX"]
	if mx.Rank != 2 || mx.Challenger != "carol" || mx.Margin == nil || *mx.Margin != -5 {
		t.Fatalf("MX behind %#v", mx)
	}
}

func TestFactionRanks_SlashNameAndOrdering(t *testing.T) {
	path := setupAggregateDB(t)
	name := "alice/bob"
	seedScores(t, path, "scores_week", [][5]any{
		{name, "colo", "SLC", int64(2), float64(10)},
		{"zoe", "colo", "SLC", int64(5), float64(20)}, // rank 1
		{name, "region", "US-UT", int64(1), float64(10)},
		{name, "country", "US", int64(3), float64(10)},
		{"other", "country", "US", int64(1), float64(5)},
	})
	router := newAggregateRouter()
	q := url.Values{}
	q.Set("name", name)
	q.Set("time", "weekly")
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/faction/ranks?"+q.Encode(), nil)
	router.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var resp FactionRanksResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Rows) != 3 {
		t.Fatalf("rows=%d %#v", len(resp.Rows), resp.Rows)
	}
	// Deterministic: country, region, colo then rank ASC, territory ASC
	if resp.Rows[0].TType != "country" || resp.Rows[0].Territory != "US" || resp.Rows[0].Rank != 1 {
		t.Fatalf("row0 %#v", resp.Rows[0])
	}
	if resp.Rows[1].TType != "region" || resp.Rows[1].Territory != "US-UT" {
		t.Fatalf("row1 %#v", resp.Rows[1])
	}
	if resp.Rows[2].TType != "colo" || resp.Rows[2].Territory != "SLC" || resp.Rows[2].Rank != 2 {
		t.Fatalf("colo rank against competitor beyond cap: %#v", resp.Rows[2])
	}
	if resp.TotalsByType.Colo != 2 || resp.TotalsByType.Region != 1 || resp.TotalsByType.Country != 3 {
		t.Fatalf("totals %#v", resp.TotalsByType)
	}
}

func TestFactionRanks_ExactRankBeyondCap(t *testing.T) {
	path := setupAggregateDB(t)
	// 502 competitors in one colo; target is last → rank 502 even with few returned user rows.
	var bulk [][5]any
	for i := 0; i < 501; i++ {
		bulk = append(bulk, [5]any{fmt.Sprintf("c%04d", i), "colo", "ORD", int64(1000 - i), float64(i)})
	}
	bulk = append(bulk, [5]any{"target", "colo", "ORD", int64(1), float64(0)})
	bulk = append(bulk, [5]any{"target", "region", "US-IL", int64(2), float64(1)})
	seedScores(t, path, "scores_day", bulk)

	router := newAggregateRouter()
	q := url.Values{"name": {"target"}, "time": {"daily"}}
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/faction/ranks?"+q.Encode(), nil)
	router.ServeHTTP(w, req)
	var resp FactionRanksResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Truncated || len(resp.Rows) != 2 {
		t.Fatalf("truncated=%v len=%d %#v", resp.Truncated, len(resp.Rows), resp.Rows)
	}
	var coloRank int64
	for _, r := range resp.Rows {
		if r.TType == "colo" && r.Territory == "ORD" {
			coloRank = r.Rank
		}
	}
	if coloRank != 502 {
		t.Fatalf("rank=%d want 502 (exact vs competitors beyond response set)", coloRank)
	}
	if resp.TotalsByType.Colo != 1 || resp.TotalsByType.Region != 2 {
		t.Fatalf("totals %#v", resp.TotalsByType)
	}
}

func TestFactionRanks_TruncationAndPreLimitTotals(t *testing.T) {
	path := setupAggregateDB(t)
	var bulk [][5]any
	for i := 0; i < 510; i++ {
		bulk = append(bulk, [5]any{"target", "region", fmt.Sprintf("R%03d", i), int64(1), float64(i)})
	}
	bulk = append(bulk, [5]any{"target", "colo", "ORD", int64(7), float64(0)})
	seedScores(t, path, "scores_month", bulk)

	router := newAggregateRouter()
	q := url.Values{"name": {"target"}, "time": {"monthly"}}
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/faction/ranks?"+q.Encode(), nil)
	router.ServeHTTP(w, req)
	var resp FactionRanksResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.Truncated || len(resp.Rows) != 500 {
		t.Fatalf("truncated=%v len=%d", resp.Truncated, len(resp.Rows))
	}
	// totals_by_type must sum all user aggregates before LIMIT (colo still counted).
	if resp.TotalsByType.Region != 510 || resp.TotalsByType.Colo != 7 {
		t.Fatalf("pre-limit totals %#v", resp.TotalsByType)
	}
}

func TestFactionRanks_InvalidAndEmpty(t *testing.T) {
	_ = setupAggregateDB(t)
	router := newAggregateRouter()

	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/faction/ranks?time=weekly", nil)
	router.ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("missing name status=%d", w.Code)
	}
	if w.Header().Get("Cache-Control") != cacheNoStore {
		t.Fatal("want no-store")
	}
	var bad struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &bad); err != nil {
		t.Fatal(err)
	}
	if bad.Error != "missing or invalid name" {
		t.Fatalf("4xx body changed: %q", bad.Error)
	}

	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/faction/ranks?name=nobody&time=weekly", nil)
	router.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("empty status=%d", w.Code)
	}
	var resp FactionRanksResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Rows) != 0 || resp.Truncated || resp.TotalsByType.Colo != 0 {
		t.Fatalf("empty %#v", resp)
	}
}

func dropScoresWeek(t *testing.T, path string) {
	t.Helper()
	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := sqlitex.ExecuteTransient(conn, "DROP TABLE scores_week;", nil); err != nil {
		t.Fatal(err)
	}
}

func assertOpaqueAggregate500(t *testing.T, body string) {
	t.Helper()
	lower := strings.ToLower(body)
	if strings.Contains(lower, "scores_") {
		t.Fatalf("500 body leaked scores_* table name: %s", body)
	}
	for _, needle := range []string{"no such table", "sqlite", "sql logic", "errmsg"} {
		if strings.Contains(lower, needle) {
			t.Fatalf("500 body leaked sqlite detail (%q): %s", needle, body)
		}
	}
	var resp struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal([]byte(body), &resp); err != nil {
		t.Fatalf("body=%s: %v", body, err)
	}
	if resp.Error != aggregateInternalErrorMsg {
		t.Fatalf("want opaque %q got %q", aggregateInternalErrorMsg, resp.Error)
	}
}

// TestAggregate_ReadSnapshotIgnoresInterleavedWriter proves N3: totals+rows share
// one DEFERRED snapshot — a write committed between the two statements is invisible.
func TestAggregate_ReadSnapshotIgnoresInterleavedWriter(t *testing.T) {
	path := setupAggregateDB(t)
	seedScores(t, path, "scores_week", [][5]any{
		{"alice", "colo", "SLC", int64(3), float64(100)},
		{"bob", "colo", "SLC", int64(1), float64(50)},
	})

	t.Cleanup(func() { aggregateBetweenQueries = nil })
	aggregateBetweenQueries = func() {
		wconn, err := db.OpenWriteConn(path)
		if err != nil {
			t.Fatalf("open write: %v", err)
		}
		defer wconn.Close()
		if err := sqlitex.ExecuteTransient(wconn, `
INSERT INTO scores_week (name, ttype, territory, ip_count, latest_ms)
VALUES ('intruder', 'colo', 'SLC', 99, 999);`, nil); err != nil {
			t.Fatalf("interleaved insert: %v", err)
		}
	}

	router := newAggregateRouter()
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/territory/colo/SLC/scores?time=weekly", nil)
	router.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("territory status=%d body=%s", w.Code, w.Body.String())
	}
	var terr TerritoryScoresResponse
	if err := json.Unmarshal(w.Body.Bytes(), &terr); err != nil {
		t.Fatal(err)
	}
	// Without DEFERRED, totals (pre-insert) would disagree with rows (post-insert).
	if terr.TotalIPCount != 4 {
		t.Fatalf("total_ip_count=%d want 4 (pre-insert snapshot)", terr.TotalIPCount)
	}
	if len(terr.Rows) != 2 {
		t.Fatalf("rows=%d want 2 (pre-insert snapshot); %#v", len(terr.Rows), terr.Rows)
	}
	for _, r := range terr.Rows {
		if r.Name == "intruder" {
			t.Fatalf("saw interleaved writer in rows: %#v", terr.Rows)
		}
	}
	if terr.Rows[0].Rank != 1 || terr.Rows[0].Name != "alice" {
		t.Fatalf("ordinal ranks broken: %#v", terr.Rows)
	}

	// Hook still armed: user ranks totals+rows must also ignore the mid-request write.
	// Pre-request DB already has intruder from the territory call; insert a different row.
	aggregateBetweenQueries = func() {
		wconn, err := db.OpenWriteConn(path)
		if err != nil {
			t.Fatalf("open write: %v", err)
		}
		defer wconn.Close()
		if err := sqlitex.ExecuteTransient(wconn, `
INSERT INTO scores_week (name, ttype, territory, ip_count, latest_ms)
VALUES ('late', 'colo', 'SLC', 50, 500);`, nil); err != nil {
			t.Fatalf("interleaved insert: %v", err)
		}
	}
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/faction/ranks?name=alice&time=weekly", nil)
	router.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("factionRanks status=%d body=%s", w.Code, w.Body.String())
	}
	var ur FactionRanksResponse
	if err := json.Unmarshal(w.Body.Bytes(), &ur); err != nil {
		t.Fatal(err)
	}
	// Snapshot at BEGIN includes intruder (rank 2) but not late.
	if ur.TotalsByType.Colo != 3 {
		t.Fatalf("totals colo=%d want 3", ur.TotalsByType.Colo)
	}
	if len(ur.Rows) != 1 || ur.Rows[0].Rank != 2 {
		t.Fatalf("want alice rank 2 vs intruder (not late): %#v", ur.Rows)
	}
}

func TestAggregate_QueryFailureOpaque500(t *testing.T) {
	path := setupAggregateDB(t)
	dropScoresWeek(t, path)
	router := newAggregateRouter()

	var logBuf bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&logBuf)
	t.Cleanup(func() { log.SetOutput(prev) })

	cases := []struct {
		name string
		path string
	}{
		{"territory", "/territory/colo/SLC/scores?time=weekly"},
		{"factionRanks", "/faction/ranks?name=alice&time=weekly"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			logBuf.Reset()
			w := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodGet, tc.path, nil)
			router.ServeHTTP(w, req)
			if w.Code != http.StatusInternalServerError {
				t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
			}
			assertOpaqueAggregate500(t, w.Body.String())
			logged := logBuf.String()
			if !strings.Contains(logged, "aggregate query failed:") {
				t.Fatalf("server log missing detail prefix: %q", logged)
			}
			if !strings.Contains(logged, "scores_week") && !strings.Contains(strings.ToLower(logged), "no such table") {
				t.Fatalf("server log missing sqlite detail: %q", logged)
			}
		})
	}
}

// assertNoScoresScan fails if any plan line is a SCAN of a scores_* table/index,
// and requires at least one SEARCH somewhere (index seek).
func assertNoScoresScan(t *testing.T, label, plan string) {
	t.Helper()
	lower := strings.ToLower(plan)
	if !strings.Contains(lower, "search") {
		t.Fatalf("%s: plan missing SEARCH (no index seek):\n%s", label, plan)
	}
	for _, line := range strings.Split(lower, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "scan ") && strings.Contains(line, "scores_") {
			t.Fatalf("%s: scores_* SCAN not allowed:\n%s\nfull plan:\n%s", label, line, plan)
		}
	}
}

// assertNoTempBTreeForOrderBy fails if the plan materializes a temp B-tree for ORDER BY
// (N1: ORDER BY…LIMIT on scores_*_rank should avoid this).
func assertNoTempBTreeForOrderBy(t *testing.T, label, plan string) {
	t.Helper()
	if strings.Contains(strings.ToUpper(plan), "USE TEMP B-TREE FOR ORDER BY") {
		t.Fatalf("%s: unexpected USE TEMP B-TREE FOR ORDER BY:\n%s", label, plan)
	}
}

func TestAggregateQueryPlansUseIndexes(t *testing.T) {
	path := setupAggregateDB(t)
	for _, table := range []string{"scores_all", "scores_hour"} {
		seedScores(t, path, table, [][5]any{
			{"alice", "colo", "SLC", int64(1), float64(1)},
			{"bob", "colo", "SLC", int64(2), float64(2)},
		})
	}
	conn, err := sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	for _, table := range []string{"scores_all", "scores_hour"} {
		checks := []struct {
			label string
			fn    func(*sqlite.Conn, string) (string, error)
		}{
			{"factionRanks/" + table, ExplainFactionRanksPlan},
			{"factionRanksTotals/" + table, ExplainFactionRanksTotalsPlan},
			{"territoryRows/" + table, ExplainTerritoryScoresPlan},
			{"territoryTotals/" + table, ExplainTerritoryScoresTotalsPlan},
		}
		for _, c := range checks {
			plan, err := c.fn(conn, table)
			if err != nil {
				t.Fatalf("%s: %v", c.label, err)
			}
			assertNoScoresScan(t, c.label, plan)
			if strings.HasPrefix(c.label, "territoryRows/") {
				assertNoTempBTreeForOrderBy(t, c.label, plan)
				if !strings.Contains(strings.ToLower(plan), "scores_") ||
					!strings.Contains(strings.ToLower(plan), "_rank") {
					t.Fatalf("%s: expected SEARCH on scores_*_rank:\n%s", c.label, plan)
				}
			}
		}
	}
}

// oracleFactionRanksSQL is the pre-F1 ROW_NUMBER form kept only for differential tests.
func oracleFactionRanksSQL(table string) string {
	return fmt.Sprintf(`
WITH user_rows AS (
  SELECT ttype, territory, ip_count, latest_ms
  FROM %s
  WHERE name = ?
),
territory_ranks AS (
  SELECT s.ttype, s.territory, s.name, s.ip_count, s.latest_ms,
         ROW_NUMBER() OVER (
           PARTITION BY s.ttype, s.territory
           ORDER BY s.ip_count DESC, s.latest_ms DESC, s.name ASC
         ) AS rank
  FROM %s s
  WHERE EXISTS (
    SELECT 1 FROM user_rows u
    WHERE u.ttype = s.ttype AND u.territory = s.territory
  )
)
SELECT ttype, territory, ip_count, latest_ms, rank
FROM territory_ranks
WHERE name = ?;`, table, table)
}

func TestFactionRanks_CountBasedMatchesOracle(t *testing.T) {
	path := setupAggregateDB(t)
	// ≥3 territories per ttype; deliberate ip_count ties AND latest_ms ties.
	seed := [][5]any{
		// colo SLC: alice=5/100, bob=5/100 (name ASC → bob before alice), carol=10/50
		{"carol", "colo", "SLC", int64(10), float64(50)},
		{"alice", "colo", "SLC", int64(5), float64(100)},
		{"bob", "colo", "SLC", int64(5), float64(100)},
		// colo DEN: alice alone
		{"alice", "colo", "DEN", int64(3), float64(10)},
		// colo ORD: alice=7/200, zoe=7/300 (zoe higher latest → rank 1)
		{"zoe", "colo", "ORD", int64(7), float64(300)},
		{"alice", "colo", "ORD", int64(7), float64(200)},
		// region: three territories with ties
		{"alice", "region", "US-UT", int64(4), float64(10)},
		{"mike", "region", "US-UT", int64(4), float64(10)},
		{"alice", "region", "US-CA", int64(2), float64(5)},
		{"nina", "region", "US-CA", int64(9), float64(1)},
		{"alice", "region", "US-NY", int64(1), float64(1)},
		{"owen", "region", "US-NY", int64(1), float64(2)},
		// country: three territories
		{"alice", "country", "US", int64(8), float64(100)},
		{"pete", "country", "US", int64(8), float64(100)},
		{"alice", "country", "CA", int64(2), float64(50)},
		{"quinn", "country", "CA", int64(3), float64(50)},
		{"alice", "country", "MX", int64(1), float64(1)},
		{"rita", "country", "MX", int64(1), float64(1)},
	}
	seedScores(t, path, "scores_all", seed)

	conn, err := sqlite.OpenConn(path, sqlite.OpenReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	type rankKey struct {
		TType, Territory string
		Count            int64
		MaxTimeMs        float64
		Rank             int64
	}
	runSQL := func(sql string, args []any) map[rankKey]struct{} {
		t.Helper()
		out := make(map[rankKey]struct{})
		if err := sqlitex.ExecuteTransient(conn, sql, &sqlitex.ExecOptions{
			Args: args,
			ResultFunc: func(stmt *sqlite.Stmt) error {
				out[rankKey{
					TType:     stmt.ColumnText(0),
					Territory: stmt.ColumnText(1),
					Count:     stmt.ColumnInt64(2),
					MaxTimeMs: stmt.ColumnFloat(3),
					Rank:      stmt.ColumnInt64(4),
				}] = struct{}{}
				return nil
			},
		}); err != nil {
			t.Fatal(err)
		}
		return out
	}

	got := runSQL(factionRanksSQL("scores_all"), []any{"alice"})
	want := runSQL(oracleFactionRanksSQL("scores_all"), []any{"alice", "alice"})
	if len(got) != len(want) {
		t.Fatalf("row count got=%d want=%d", len(got), len(want))
	}
	for k := range want {
		if _, ok := got[k]; !ok {
			t.Fatalf("missing oracle row %#v; got=%v", k, got)
		}
	}
	if len(got) < 9 {
		t.Fatalf("expected ≥9 alice placements, got %d", len(got))
	}
}
