package main

import (
	"errors"
	"testing"
	"time"
)

func TestNextBackoffDelay_DoublesUntilCap(t *testing.T) {
	d := time.Second
	want := []time.Duration{
		2 * time.Second,
		4 * time.Second,
		8 * time.Second,
		16 * time.Second,
		32 * time.Second,
		60 * time.Second,
		60 * time.Second,
	}
	for i, w := range want {
		d = nextBackoffDelay(d)
		if d != w {
			t.Fatalf("step %d: got %v want %v", i, d, w)
		}
	}
}

func TestLoopBackoff_Reset(t *testing.T) {
	b := newLoopBackoff()
	b.delay = 60 * time.Second
	b.reset()
	if b.delay != time.Second {
		t.Fatalf("reset delay=%v want 1s", b.delay)
	}
}

func TestIsSQLiteBusy(t *testing.T) {
	if !isSQLiteBusy(errors.New("sqlite: SQLITE_BUSY: database is locked")) {
		t.Fatal("expected SQLITE_BUSY match")
	}
	if !isSQLiteBusy(errors.New("database is locked")) {
		t.Fatal("expected locked match")
	}
	if isSQLiteBusy(errors.New("constraint failed")) {
		t.Fatal("false positive")
	}
	if isSQLiteBusy(nil) {
		t.Fatal("nil should be false")
	}
}
