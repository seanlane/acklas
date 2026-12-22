package scores

import (
	"context"
	"errors"
	"testing"

	"sean.lane.sh/api/claims"
)

// T4 — same-name refresh moves minute bucket without inflating window ip_count.
func TestT4_SameNameRefreshMovesBucket(t *testing.T) {
	TestWindowDeltas_SameNameRefreshMovesMinuteBucket(t)
}

// T7 — late arrival (below watermark) updates claims/scores_all only.
func TestT7_LateArrivalWindowsUnchanged(t *testing.T) {
	TestWindowDeltas_LateArrivalSkipsExpiredWindows(t)
}

// T8 — sweep tx failure rolls back watermarks+decrements; retry does not double-decrement.
func TestT8_SweepRetryNoDoubleDecrement(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()
	forceLiveWindows(t, e)

	if err := e.ApplyBatch(context.Background(), []claims.Claim{{
		Ip: "9.9.9.9", Name: "t8", Colo: "ORD", Country: "US", Region: "US-IL", TimeMs: 90_000,
	}}); err != nil {
		t.Fatal(err)
	}
	beforeN, ok := scoreIPCount(t, e, "scores_hour", "t8", "colo", "ORD")
	if !ok || beforeN != 1 {
		t.Fatalf("setup scores_hour=%d", beforeN)
	}
	beforeWM := readWM(t, e, "hour")

	e.sweepBeforeCommit = func() error { return errors.New("injected sweep failure") }
	if err := e.sweepAt(context.Background(), 3_660_000); err == nil {
		t.Fatal("expected injected failure")
	}
	e.sweepBeforeCommit = nil

	if readWM(t, e, "hour") != beforeWM {
		t.Fatal("failed sweep must not advance watermark")
	}
	if n, ok := scoreIPCount(t, e, "scores_hour", "t8", "colo", "ORD"); !ok || n != beforeN {
		t.Fatalf("failed sweep must not decrement scores_hour got %d", n)
	}
	if _, ok := bucketIPCount(t, e, "bucket_minute", "t8", "colo", "ORD", 1); !ok {
		t.Fatal("failed sweep must keep bucket_minute")
	}

	// Successful retry expires once.
	if err := e.sweepAt(context.Background(), 3_660_000); err != nil {
		t.Fatal(err)
	}
	if _, ok := scoreIPCount(t, e, "scores_hour", "t8", "colo", "ORD"); ok {
		t.Fatal("after successful sweep scores_hour should be gone")
	}
	// Second identical sweep is a no-op (no double-decrement / no panic).
	if err := e.sweepAt(context.Background(), 3_660_000); err != nil {
		t.Fatal(err)
	}
}
