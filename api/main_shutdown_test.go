package main

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRunHTTPServer_GracefulShutdownOnCtxDone(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/ping", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "pong")
	})
	srv := &http.Server{Handler: mux}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- runHTTPServer(ctx, srv, ln, 2*time.Second) }()

	// Server answers while ctx is live.
	resp, err := http.Get("http://" + ln.Addr().String() + "/ping")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status=%d want 200", resp.StatusCode)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("graceful shutdown returned error: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("runHTTPServer did not return after ctx cancel")
	}
}

func TestRunHTTPServer_ListenerErrorPropagates(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: http.NewServeMux()}
	// Close the listener out from under Serve → non-ErrServerClosed error.
	ln.Close()

	err = runHTTPServer(context.Background(), srv, ln, time.Second)
	if err == nil {
		t.Fatal("expected error from dead listener")
	}
}

func TestAppendPoisonLogCapped_RotatesAtCap(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "poison.ndjson")

	// First write creates the file; small cap forces rotation on the next append.
	if err := appendPoisonLogCapped(path, strings.Repeat("x", 100), "lease-1", 50); err != nil {
		t.Fatal(err)
	}
	if err := appendPoisonLogCapped(path, "second", "lease-2", 50); err != nil {
		t.Fatal(err)
	}

	rotated, err := os.ReadFile(path + ".1")
	if err != nil {
		t.Fatalf("expected rotated file: %v", err)
	}
	if !strings.Contains(string(rotated), "lease-1") {
		t.Fatalf("rotated file missing first line: %q", rotated)
	}
	current, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(current), "lease-2") || strings.Contains(string(current), "lease-1") {
		t.Fatalf("current file wrong contents: %q", current)
	}
}

func TestAppendPoisonLogCapped_NoRotationWhenDisabled(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "poison.ndjson")
	for i := 0; i < 3; i++ {
		if err := appendPoisonLogCapped(path, strings.Repeat("y", 100), "lease", 0); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := os.Stat(path + ".1"); !os.IsNotExist(err) {
		t.Fatalf("rotation should be disabled with maxBytes<=0, stat err=%v", err)
	}
}

func TestParseRefreshMS(t *testing.T) {
	if d, err := parseRefreshMS(""); err != nil || d != 10*time.Second {
		t.Fatalf("empty → (%v,%v), want 10s", d, err)
	}
	if d, err := parseRefreshMS("2500"); err != nil || d != 2500*time.Millisecond {
		t.Fatalf("2500 → (%v,%v), want 2.5s", d, err)
	}
	for _, bad := range []string{"0", "-5", "abc"} {
		if _, err := parseRefreshMS(bad); err == nil {
			t.Fatalf("parseRefreshMS(%q) should error", bad)
		}
	}
}
