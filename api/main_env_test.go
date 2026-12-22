package main

import (
	"strings"
	"testing"
	"time"

	"sean.lane.sh/api/config"
)

func TestQueuePollDelay(t *testing.T) {
	cases := []struct {
		name         string
		pulledCount  int
		idleMs       int
		busyMs       int
		want         time.Duration
	}{
		{name: "empty uses idle", pulledCount: 0, idleMs: 10000, busyMs: 1000, want: 10 * time.Second},
		{name: "nonempty uses busy", pulledCount: 1, idleMs: 10000, busyMs: 1000, want: time.Second},
		{name: "many uses busy", pulledCount: 50, idleMs: 5000, busyMs: 250, want: 250 * time.Millisecond},
		{name: "env override idle", pulledCount: 0, idleMs: 2000, busyMs: 500, want: 2 * time.Second},
		{name: "env override busy", pulledCount: 3, idleMs: 2000, busyMs: 500, want: 500 * time.Millisecond},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := queuePollDelay(tc.pulledCount, tc.idleMs, tc.busyMs)
			if got != tc.want {
				t.Fatalf("queuePollDelay(%d,%d,%d)=%v want %v", tc.pulledCount, tc.idleMs, tc.busyMs, got, tc.want)
			}
		})
	}
}

func TestEnvPositiveInt(t *testing.T) {
	const key = "APP_QUEUE_POLL_MS"
	cases := []struct {
		name string
		raw  string // "" = unset/empty via t.Setenv
		def  int
		want int
	}{
		{name: "unset uses default", raw: "", def: 10000, want: 10000},
		{name: "override", raw: "2000", def: 10000, want: 2000},
		{name: "zero falls back", raw: "0", def: 10000, want: 10000},
		{name: "negative falls back", raw: "-5", def: 1000, want: 1000},
		{name: "bogus falls back", raw: "nope", def: 1000, want: 1000},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(key, tc.raw)
			if got := envPositiveInt(key, tc.def); got != tc.want {
				t.Fatalf("envPositiveInt(%q,%d)=%d want %d", key, tc.def, got, tc.want)
			}
		})
	}
}

func TestSSEEnabledEnvParsing_CallSite(t *testing.T) {
	// Mirrors main: sseEnabled := config.EnvBool("APP_SSE_ENABLED", false)
	const key = "APP_SSE_ENABLED"
	cases := []struct {
		raw  string
		want bool
	}{
		{raw: "", want: false},
		{raw: "yes", want: true},
		{raw: "on", want: true},
		{raw: "1", want: true},
		{raw: "no", want: false},
		{raw: "bogus", want: false},
	}
	for _, tc := range cases {
		t.Run(tc.raw, func(t *testing.T) {
			t.Setenv(key, tc.raw)
			if got := config.EnvBool(key, false); got != tc.want {
				t.Fatalf("got %v want %v", got, tc.want)
			}
		})
	}
}

func TestParseScoringMode(t *testing.T) {
	got, err := parseScoringMode("")
	if err != nil || got != "incremental" {
		t.Fatalf("empty: got %q err=%v want incremental", got, err)
	}
	got, err = parseScoringMode("  INCREMENTAL ")
	if err != nil || got != "incremental" {
		t.Fatalf("incremental: got %q err=%v", got, err)
	}
	_, err = parseScoringMode("fullscan")
	if err == nil || !strings.Contains(err.Error(), "fullscan") {
		t.Fatalf("fullscan want error, got %v", err)
	}
	_, err = parseScoringMode("bogus")
	if err == nil {
		t.Fatal("bogus want error")
	}
}
