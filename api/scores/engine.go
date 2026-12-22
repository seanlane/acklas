package scores

import (
	"context"
	"errors"
	"log"
	"os"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"sean.lane.sh/api/claims"
	"zombiezen.com/go/sqlite"
)

// ErrClosed is returned when ApplyBatch/Close is used after Close.
var ErrClosed = errors.New("scores engine closed")

const defaultSweepMS = 60_000

// Config holds Engine runtime options.
type Config struct {
	// SweepInterval is the write-loop ticker period. Zero disables the ticker
	// (tests still call Sweep). Default via ConfigFromEnv: APP_SWEEP_MS or 60s.
	SweepInterval time.Duration
}

// ConfigFromEnv reads APP_SWEEP_MS (default 60000).
func ConfigFromEnv() Config {
	ms := defaultSweepMS
	if v := os.Getenv("APP_SWEEP_MS"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			log.Printf("invalid APP_SWEEP_MS=%q; using %d", v, defaultSweepMS)
		} else {
			ms = n
		}
	}
	return Config{SweepInterval: time.Duration(ms) * time.Millisecond}
}

type applyReq struct {
	ctx    context.Context
	claims []claims.Claim
	reply  chan error
}

type sweepReq struct {
	ctx   context.Context
	nowMs int64 // 0 → Engine.nowUnixMilli()
	reply chan error
}

// Engine owns a dedicated write sqlite.Conn and serializes all mutations on one goroutine (api/AGENTS.md W1).
type Engine struct {
	conn *sqlite.Conn
	cfg  Config

	reqs           chan applyReq
	sweepReqs      chan sweepReq
	deleteIPReqs   chan deleteIPReq
	deleteNameReqs chan deleteNameReq
	stop           chan struct{}
	closed         atomic.Bool

	wg sync.WaitGroup

	// Optional test hook: called with +1 on enter / -1 on exit of applyBatchGuarded.
	inFlightHook func(delta int)
	// Optional clock for Sweep tests.
	nowFunc func() int64
	// Optional: if set, runSweep calls this after window work and before COMMIT (T8).
	sweepBeforeCommit func() error

	// Prepared statements for the write conn (lazy; write-loop only).
	stmts *writeStmts
}

// NewEngine starts the single-writer loop. The Engine takes ownership of conn and closes it on Close.
func NewEngine(conn *sqlite.Conn, cfg Config) *Engine {
	e := &Engine{
		conn:           conn,
		cfg:            cfg,
		reqs:           make(chan applyReq),
		sweepReqs:      make(chan sweepReq),
		deleteIPReqs:   make(chan deleteIPReq),
		deleteNameReqs: make(chan deleteNameReq),
		stop:           make(chan struct{}),
	}
	e.wg.Add(1)
	go e.loop()
	return e
}

func (e *Engine) nowUnixMilli() int64 {
	if e.nowFunc != nil {
		return e.nowFunc()
	}
	return time.Now().UnixMilli()
}

func (e *Engine) loop() {
	defer e.wg.Done()

	var tickC <-chan time.Time
	if e.cfg.SweepInterval > 0 {
		t := time.NewTicker(e.cfg.SweepInterval)
		defer t.Stop()
		tickC = t.C
	}

	for {
		select {
		case <-e.stop:
			return
		case <-tickC:
			if err := e.runSweep(context.Background(), 0); err != nil {
				log.Printf("sweep failed (retry next tick): %+v", err)
			}
		case req := <-e.reqs:
			if err := req.ctx.Err(); err != nil {
				req.reply <- err
				continue
			}
			_, err := e.applyBatchGuarded(req.ctx, req.claims)
			req.reply <- err
		case req := <-e.sweepReqs:
			if err := req.ctx.Err(); err != nil {
				req.reply <- err
				continue
			}
			req.reply <- e.runSweep(req.ctx, req.nowMs)
		case req := <-e.deleteIPReqs:
			if err := req.ctx.Err(); err != nil {
				req.reply <- deleteIPResult{err: err}
				continue
			}
			ok, err := e.runDeleteIP(req.ctx, req.ip)
			req.reply <- deleteIPResult{ok: ok, err: err}
		case req := <-e.deleteNameReqs:
			if err := req.ctx.Err(); err != nil {
				req.reply <- deleteNameResult{err: err}
				continue
			}
			n, err := e.runDeleteName(req.ctx, req.name)
			req.reply <- deleteNameResult{n: n, err: err}
		}
	}
}

// ApplyBatch runs one batch on the write loop and blocks until the loop finishes or ctx cancels.
func (e *Engine) ApplyBatch(ctx context.Context, batch []claims.Claim) error {
	if e.closed.Load() {
		return ErrClosed
	}
	reply := make(chan error, 1)
	req := applyReq{ctx: ctx, claims: batch, reply: reply}

	select {
	case <-e.stop:
		return ErrClosed
	case <-ctx.Done():
		return ctx.Err()
	case e.reqs <- req:
	}

	select {
	case err := <-reply:
		return err
	case <-ctx.Done():
		return ctx.Err()
	case <-e.stop:
		return ErrClosed
	}
}

// Sweep runs one expiry pass on the write loop (api/AGENTS.md "Sweeper").
func (e *Engine) Sweep(ctx context.Context) error {
	return e.sweepAt(ctx, 0)
}

func (e *Engine) sweepAt(ctx context.Context, nowMs int64) error {
	if e.closed.Load() {
		return ErrClosed
	}
	reply := make(chan error, 1)
	req := sweepReq{ctx: ctx, nowMs: nowMs, reply: reply}

	select {
	case <-e.stop:
		return ErrClosed
	case <-ctx.Done():
		return ctx.Err()
	case e.sweepReqs <- req:
	}

	select {
	case err := <-reply:
		return err
	case <-ctx.Done():
		return ctx.Err()
	case <-e.stop:
		return ErrClosed
	}
}

// Close stops the write loop, drains in-flight callers, and closes the dedicated conn.
func (e *Engine) Close() error {
	if !e.closed.CompareAndSwap(false, true) {
		return ErrClosed
	}
	close(e.stop)
	e.wg.Wait()
	e.finalizeWriteStmts()
	if e.conn != nil {
		err := e.conn.Close()
		e.conn = nil
		return err
	}
	return nil
}
