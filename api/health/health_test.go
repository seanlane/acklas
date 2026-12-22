package health

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func init() {
	gin.SetMode(gin.TestMode)
}

func newTestTracker(start time.Time) (*Tracker, *time.Time) {
	now := start
	t := NewTracker()
	t.nowFn = func() time.Time { return now }
	t.startMs = start.UnixMilli()
	t.lastRefreshMs.Store(start.UnixMilli())
	t.lastPollMs.Store(start.UnixMilli())
	return t, &now
}

func TestEvaluate_OkWithinThresholds(t *testing.T) {
	start := time.Unix(1_700_000_000, 0)
	tr, now := newTestTracker(start)
	*now = start.Add(30 * time.Second)

	s := tr.Evaluate(time.Minute, 5*time.Minute)
	if s.Status != "ok" {
		t.Fatalf("status=%q want ok (%+v)", s.Status, s)
	}
	if s.RefreshAgeMs != 30_000 || s.PollAgeMs != 30_000 {
		t.Fatalf("ages wrong: %+v", s)
	}
}

func TestEvaluate_DegradedWhenRefreshStale(t *testing.T) {
	start := time.Unix(1_700_000_000, 0)
	tr, now := newTestTracker(start)

	// Poll keeps going; refresh stalls.
	*now = start.Add(2 * time.Minute)
	tr.MarkPoll()
	*now = start.Add(3 * time.Minute)

	s := tr.Evaluate(time.Minute, 5*time.Minute)
	if s.Status != "degraded" {
		t.Fatalf("status=%q want degraded (%+v)", s.Status, s)
	}
}

func TestEvaluate_DegradedWhenPollStale(t *testing.T) {
	start := time.Unix(1_700_000_000, 0)
	tr, now := newTestTracker(start)

	*now = start.Add(6 * time.Minute)
	tr.MarkRefresh()

	s := tr.Evaluate(time.Minute, 5*time.Minute)
	if s.Status != "degraded" {
		t.Fatalf("status=%q want degraded (%+v)", s.Status, s)
	}
}

func TestMarkRecovers(t *testing.T) {
	start := time.Unix(1_700_000_000, 0)
	tr, now := newTestTracker(start)

	*now = start.Add(10 * time.Minute)
	if s := tr.Evaluate(time.Minute, 5*time.Minute); s.Status != "degraded" {
		t.Fatalf("precondition: want degraded, got %+v", s)
	}
	tr.MarkRefresh()
	tr.MarkPoll()
	if s := tr.Evaluate(time.Minute, 5*time.Minute); s.Status != "ok" {
		t.Fatalf("after marks: want ok, got %+v", s)
	}
}

func TestRefreshThreshold(t *testing.T) {
	if got := RefreshThreshold(10 * time.Second); got != time.Minute {
		t.Fatalf("10s cadence → %v, want 60s floor", got)
	}
	if got := RefreshThreshold(30 * time.Second); got != 3*time.Minute {
		t.Fatalf("30s cadence → %v, want 3m", got)
	}
}

func TestHandler_StatusCodes(t *testing.T) {
	start := time.Unix(1_700_000_000, 0)
	tr, now := newTestTracker(start)
	router := gin.New()
	router.GET("/healthz", Handler(tr, 10*time.Second))

	// Healthy right after start.
	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("healthy: code=%d body=%s", w.Code, w.Body.String())
	}
	var s Status
	if err := json.Unmarshal(w.Body.Bytes(), &s); err != nil {
		t.Fatal(err)
	}
	if s.Status != "ok" {
		t.Fatalf("body status=%q want ok", s.Status)
	}

	// Stale → 503.
	*now = start.Add(10 * time.Minute)
	w = httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("stale: code=%d body=%s", w.Code, w.Body.String())
	}
}
