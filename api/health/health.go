// Package health tracks liveness of the two long-running loops (score refresh,
// queue poll) and serves GET /healthz. It observes only — it never mutates
// engine or DB state (api/AGENTS.md W11 untouched).
package health

import (
	"net/http"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
)

// Tracker records the last time each loop made forward progress.
// Zero value is not usable; call NewTracker.
type Tracker struct {
	startMs       int64
	lastRefreshMs atomic.Int64
	lastPollMs    atomic.Int64
	nowFn         func() time.Time // tests; nil → time.Now
}

func NewTracker() *Tracker {
	t := &Tracker{startMs: time.Now().UnixMilli()}
	// Start with "as of process start" so /healthz reports a bounded age
	// (not unhealthy) during startup grace.
	t.lastRefreshMs.Store(t.startMs)
	t.lastPollMs.Store(t.startMs)
	return t
}

func (t *Tracker) now() time.Time {
	if t.nowFn != nil {
		return t.nowFn()
	}
	return time.Now()
}

// MarkRefresh records a successful score refresh. Nil-safe (tests pass nil trackers).
func (t *Tracker) MarkRefresh() {
	if t == nil {
		return
	}
	t.lastRefreshMs.Store(t.now().UnixMilli())
}

// MarkPoll records a successful queue pull (empty pulls count — the loop is alive).
// Nil-safe (tests pass nil trackers).
func (t *Tracker) MarkPoll() {
	if t == nil {
		return
	}
	t.lastPollMs.Store(t.now().UnixMilli())
}

// Status is the /healthz response body.
type Status struct {
	Status       string `json:"status"` // "ok" or "degraded"
	UptimeMs     int64  `json:"uptime_ms"`
	RefreshAgeMs int64  `json:"refresh_age_ms"`
	PollAgeMs    int64  `json:"poll_age_ms"`
}

// Evaluate returns the current status against the given thresholds.
func (t *Tracker) Evaluate(refreshUnhealthyAfter, pollUnhealthyAfter time.Duration) Status {
	nowMs := t.now().UnixMilli()
	refreshAge := nowMs - t.lastRefreshMs.Load()
	pollAge := nowMs - t.lastPollMs.Load()
	status := "ok"
	if refreshAge > refreshUnhealthyAfter.Milliseconds() || pollAge > pollUnhealthyAfter.Milliseconds() {
		status = "degraded"
	}
	return Status{
		Status:       status,
		UptimeMs:     nowMs - t.startMs,
		RefreshAgeMs: refreshAge,
		PollAgeMs:    pollAge,
	}
}

// RefreshThreshold derives the unhealthy cutoff from the configured refresh
// cadence: 6 missed cycles, floored at 60s so backoff blips don't flap it.
func RefreshThreshold(refreshEvery time.Duration) time.Duration {
	th := 6 * refreshEvery
	if th < time.Minute {
		th = time.Minute
	}
	return th
}

// PollThreshold is fixed: the poll loop runs every 10s with backoff capped at
// 60s, so 5 minutes of silence means repeated consecutive failures.
const PollThreshold = 5 * time.Minute

// Handler serves GET /healthz: 200 + JSON when ok, 503 + JSON when degraded.
func Handler(t *Tracker, refreshEvery time.Duration) gin.HandlerFunc {
	refreshTh := RefreshThreshold(refreshEvery)
	return func(c *gin.Context) {
		s := t.Evaluate(refreshTh, PollThreshold)
		code := http.StatusOK
		if s.Status != "ok" {
			code = http.StatusServiceUnavailable
		}
		c.JSON(code, s)
	}
}
