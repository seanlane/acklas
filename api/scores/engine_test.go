package scores

import (
	"context"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"sean.lane.sh/api/claims"
	"sean.lane.sh/api/db"
)

func newTestEngine(t testing.TB) *Engine {
	t.Helper()
	path := filepath.Join(t.TempDir(), "engine.db")
	// Ensure claims (+ v2 scores_all) exist before opening the write conn.
	if err := db.InitSqlite(path); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.CloseSqlite() })
	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	return NewEngine(conn, Config{})
}

func TestApplyBatch_SerializesConcurrentCallers(t *testing.T) {
	e := newTestEngine(t)
	defer func() { _ = e.Close() }()

	var mu sync.Mutex
	var maxInFlight, inFlight int
	e.inFlightHook = func(delta int) {
		mu.Lock()
		defer mu.Unlock()
		inFlight += delta
		if inFlight > maxInFlight {
			maxInFlight = inFlight
		}
		if inFlight < 0 {
			t.Error("inFlight went negative")
		}
		time.Sleep(2 * time.Millisecond) // widen race window if concurrency slips
	}

	const n = 32
	started := make(chan struct{}, n)
	release := make(chan struct{})

	var wg sync.WaitGroup
	wg.Add(n)
	errs := make(chan error, n)
	for i := 0; i < n; i++ {
		go func() {
			defer wg.Done()
			started <- struct{}{}
			<-release
			errs <- e.ApplyBatch(context.Background(), []claims.Claim{{Name: "x", Ip: "1.1.1.1"}})
		}()
	}
	for i := 0; i < n; i++ {
		<-started
	}
	close(release)
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("ApplyBatch: %v", err)
		}
	}
	if maxInFlight != 1 {
		t.Fatalf("max in-flight ApplyBatch handlers=%d want 1 (serialized)", maxInFlight)
	}

	if err := e.Close(); err != nil {
		t.Fatal(err)
	}
	if err := e.ApplyBatch(context.Background(), nil); err != ErrClosed {
		t.Fatalf("after Close got %v want ErrClosed", err)
	}
}

func TestApplyBatch_ContextCancelBeforeEnqueue(t *testing.T) {
	e := newTestEngine(t)
	defer e.Close()

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	err := e.ApplyBatch(ctx, nil)
	if err == nil {
		t.Fatal("expected ctx error")
	}
}

func TestClose_DrainsCleanly(t *testing.T) {
	e := newTestEngine(t)

	done := make(chan error, 1)
	go func() {
		done <- e.ApplyBatch(context.Background(), []claims.Claim{{Name: "a"}})
	}()

	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("ApplyBatch hung")
	}

	if err := e.Close(); err != nil {
		t.Fatal(err)
	}
	if err := e.Close(); err != ErrClosed {
		t.Fatalf("second Close: %v want ErrClosed", err)
	}
}

func TestOpenWriteConn_BusyTimeoutConfigured(t *testing.T) {
	path := filepath.Join(t.TempDir(), "w.db")
	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	stmt, _, err := conn.PrepareTransient(`PRAGMA busy_timeout`)
	if err != nil {
		t.Fatal(err)
	}
	defer stmt.Finalize()
	ok, err := stmt.Step()
	if err != nil || !ok {
		t.Fatalf("step: ok=%v err=%v", ok, err)
	}
	if got := stmt.ColumnInt(0); got != 5000 {
		t.Fatalf("busy_timeout=%d want 5000", got)
	}
}
