package main

import (
	"bytes"
	"errors"
	"log"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestServeAdminListener_BackoffGrowsAndLogs(t *testing.T) {
	var buf bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&buf)
	t.Cleanup(func() { log.SetOutput(prev) })

	adminBackoff := newLoopBackoff()
	queueBackoff := newLoopBackoff()
	queueBackoff.delay = 16 * time.Second // must stay untouched

	var sleepCalls int
	adminBackoff.sleepFn = func(d time.Duration) {
		sleepCalls++
		if d < time.Millisecond {
			t.Fatalf("tight-loop sleep %v", d)
		}
	}

	const failures = 8
	var listenCalls int
	listen := func(addr string, handler http.Handler) error {
		listenCalls++
		if addr != "127.0.0.1:8124" {
			t.Fatalf("addr=%q", addr)
		}
		if handler == nil {
			t.Fatal("nil handler")
		}
		return errors.New("bind: address already in use")
	}

	serveAdminListener("127.0.0.1:8124", http.NewServeMux(), listen, adminBackoff, failures)

	if listenCalls != failures {
		t.Fatalf("listenCalls=%d want %d", listenCalls, failures)
	}
	// N failures → N-1 sleeps (exit before sleep after last attempt)
	if sleepCalls != failures-1 {
		t.Fatalf("sleepCalls=%d want %d", sleepCalls, failures-1)
	}

	// After 7 sleeps from 1s: 2,4,8,16,32,60,60 → delay should be capped at 60s
	if adminBackoff.delay != 60*time.Second {
		t.Fatalf("admin backoff delay=%v want 60s after growth", adminBackoff.delay)
	}
	if queueBackoff.delay != 16*time.Second {
		t.Fatalf("queue backoff mutated: %v", queueBackoff.delay)
	}

	logs := buf.String()
	if c := strings.Count(logs, "admin listener stopped:"); c != failures {
		t.Fatalf("logged attempts=%d want %d; log=%q", c, failures, logs)
	}
	if !strings.Contains(logs, "bind: address already in use") {
		t.Fatalf("missing error in log: %q", logs)
	}
}

func TestServeAdminListener_NilListenUsesDefaultAndStops(t *testing.T) {
	// Ensure maxAttempts short-circuits even if listen keeps failing via injection.
	b := newLoopBackoff()
	b.sleepFn = func(time.Duration) {}
	calls := 0
	listen := func(string, http.Handler) error {
		calls++
		return errors.New("fail")
	}
	serveAdminListener("127.0.0.1:1", nil, listen, b, 3)
	if calls != 3 {
		t.Fatalf("calls=%d", calls)
	}
}
