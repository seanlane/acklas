package sse

import (
	"testing"
	"time"

	"sean.lane.sh/api/claims"
)

func TestBroadcastDoesNotStallOnUnreadClient(t *testing.T) {
	s := NewServer(true)
	slow := make(ClientChan) // unbuffered, never read → would block on send
	fast := make(ClientChan, 1)

	s.NewClients <- slow
	s.NewClients <- fast
	// Allow listen to register clients (and trySend initial event to both).
	time.Sleep(50 * time.Millisecond)

	// Drain fast's initial event if present so capacity is free for broadcast.
	select {
	case <-fast:
	default:
	}

	done := make(chan struct{})
	go func() {
		s.Message <- Event{Name: "ping", Data: "x"}
		close(done)
	}()

	select {
	case <-done:
		// Broadcast completed without waiting on slow client.
	case <-time.After(2 * time.Second):
		t.Fatal("broadcast stalled behind unread client channel")
	}

	select {
	case msg := <-fast:
		if msg == "" {
			t.Fatal("fast client got empty message")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("fast client did not receive broadcast")
	}
}

func TestUpdateScoresDisabledSkipsBroadcast(t *testing.T) {
	s := NewServer(false)
	if s.Enabled() {
		t.Fatal("expected disabled server")
	}
	done := make(chan struct{})
	go func() {
		s.UpdateScores(claims.ScoreData{})
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("UpdateScores blocked when SSE disabled")
	}
}

func TestTrySendDropsWhenFull(t *testing.T) {
	ch := make(ClientChan) // unbuffered, no receiver
	trySend(ch, "msg")
	// If we got here without blocking, drop path works.
}
