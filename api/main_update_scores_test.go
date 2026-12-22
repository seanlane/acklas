package main

import (
	"bytes"
	"log"
	"strings"
	"testing"
	"time"
)

func TestUpdateScoresLoop_BogusModeReturnsWithoutFatal(t *testing.T) {
	var buf bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&buf)
	t.Cleanup(func() { log.SetOutput(prev) })

	done := make(chan struct{})
	go func() {
		updateScoresLoop("bogus", time.Hour, nil, nil, nil, nil)
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("updateScoresLoop did not return promptly for bogus mode")
	}
	if !strings.Contains(buf.String(), "unsupported mode") {
		t.Fatalf("expected error log, got %q", buf.String())
	}
}
