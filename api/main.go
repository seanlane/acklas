package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"math/rand/v2"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/cloudflare/cloudflare-go/v7"
	"github.com/cloudflare/cloudflare-go/v7/option"
	"github.com/cloudflare/cloudflare-go/v7/queues"

	"github.com/cockroachdb/errors"
	"github.com/gin-gonic/gin"

	"sean.lane.sh/api/admin"
	"sean.lane.sh/api/audit"
	"sean.lane.sh/api/claims"
	"sean.lane.sh/api/config"
	"sean.lane.sh/api/db"
	"sean.lane.sh/api/health"
	"sean.lane.sh/api/publish"
	"sean.lane.sh/api/scores"
	"sean.lane.sh/api/sse"
)

// loopBackoff is the poll-error backoff: 1s → 2s → … → 60s cap with ±20% jitter; reset on success.
type loopBackoff struct {
	delay   time.Duration
	sleepFn func(time.Duration) // tests; nil → time.Sleep
}

func newLoopBackoff() *loopBackoff {
	return &loopBackoff{delay: time.Second}
}

func (b *loopBackoff) reset() {
	b.delay = time.Second
}

func (b *loopBackoff) sleep(err error) {
	if err != nil && isSQLiteBusy(err) {
		log.Printf("SQLITE_BUSY observed (W1 violation once engine lands): %+v", err)
	}
	jitter := 1.0 + (rand.Float64()*0.4 - 0.2) // ±20%
	d := time.Duration(float64(b.delay) * jitter)
	if d < time.Millisecond {
		d = time.Millisecond
	}
	log.Printf("backing off %v after error: %+v", d, err)
	if b.sleepFn != nil {
		b.sleepFn(d)
	} else {
		time.Sleep(d)
	}
	b.delay = nextBackoffDelay(b.delay)
}

func nextBackoffDelay(cur time.Duration) time.Duration {
	next := cur * 2
	if next > 60*time.Second {
		return 60 * time.Second
	}
	return next
}

func isSQLiteBusy(err error) bool {
	if err == nil {
		return false
	}
	s := strings.ToUpper(err.Error())
	return strings.Contains(s, "SQLITE_BUSY") || strings.Contains(s, "DATABASE IS LOCKED")
}

// listenAndServeFunc is injectable for admin listener retry tests.
type listenAndServeFunc func(addr string, handler http.Handler) error

// serveAdminListener runs listen in a retry loop with its own backoff.
// ListenAndServe only returns on error, so backoff is never reset here —
// process restart resets the local backoff. maxAttempts<=0 means forever.
// Does not call log.Fatal; must not share queue-poller backoff state.
func serveAdminListener(addr string, handler http.Handler, listen listenAndServeFunc, backoff *loopBackoff, maxAttempts int) {
	if listen == nil {
		listen = http.ListenAndServe
	}
	if backoff == nil {
		backoff = newLoopBackoff()
	}
	for attempt := 1; ; attempt++ {
		err := listen(addr, handler)
		if err != nil {
			log.Printf("admin listener stopped: %v", err)
		} else {
			log.Printf("admin listener stopped: unexpected nil error return")
			err = errors.New("admin listener returned nil error")
		}
		if maxAttempts > 0 && attempt >= maxAttempts {
			return
		}
		backoff.sleep(err)
	}
}

func envInt(key string, defaultVal int) int {
	raw := os.Getenv(key)
	if raw == "" {
		return defaultVal
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		log.Printf("invalid %s=%q, using default %d", key, raw, defaultVal)
		return defaultVal
	}
	return n
}

// envPositiveInt parses key as a positive int; empty/invalid/≤0 → defaultVal.
func envPositiveInt(key string, defaultVal int) int {
	raw := os.Getenv(key)
	if raw == "" {
		return defaultVal
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n <= 0 {
		log.Printf("invalid %s=%q, using default %d", key, raw, defaultVal)
		return defaultVal
	}
	return n
}

func envOrDefault(key, defaultVal string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return defaultVal
}

func main() {
	auditMode := flag.Bool("audit", false, "compare scores_all to SQLite reference and exit (DB_PATH only)")
	rebuildMode := flag.Bool("rebuild", false, "rebuild scores_all from claims under exclusive lock and exit (DB_PATH only; stop the API first)")
	flag.Parse()

	// run() owns all defers (engine/DB close). main only maps error → exit code,
	// so cleanup runs on both fatal errors and graceful shutdown.
	if err := run(*auditMode, *rebuildMode); err != nil {
		log.Printf("fatal: %+v", err)
		os.Exit(1)
	}
}

func run(auditMode, rebuildMode bool) error {
	if auditMode || rebuildMode {
		dbPath := os.Getenv("DB_PATH")
		if dbPath == "" {
			return errors.New("DB_PATH env variable required for -audit/-rebuild")
		}
		if auditMode && rebuildMode {
			return errors.New("use only one of -audit or -rebuild")
		}
		if rebuildMode {
			if err := audit.RunRebuild(dbPath); err != nil {
				return errors.Wrap(err, "rebuild failed")
			}
			log.Printf("rebuild ok")
			return nil
		}
		if err := audit.RunAudit(dbPath); err != nil {
			return errors.Wrap(err, "audit failed")
		}
		return nil
	}

	// Verify we have the Cloudflare env variables
	if os.Getenv("CLOUDFLARE_API_TOKEN") == "" {
		return errors.New("Missing CLOUDFLARE_API_TOKEN env variable")
	}

	if os.Getenv("CLOUDFLARE_ACCOUNT_ID") == "" {
		return errors.New("Missing CLOUDFLARE_ACCOUNT_ID env variable")
	}

	if os.Getenv("CLOUDFLARE_QUEUE_ID") == "" {
		return errors.New("Missing CLOUDFLARE_QUEUE_ID env variable")
	}

	if os.Getenv("DB_PATH") == "" {
		return errors.New("Missing DB_PATH env variable")
	}

	// Fail fast on bad knobs before opening the DB.
	scoringMode, err := parseScoringMode(os.Getenv("APP_SCORING_MODE"))
	if err != nil {
		return err
	}
	refreshEvery, err := parseRefreshMS(os.Getenv("APP_REFRESH_MS"))
	if err != nil {
		return err
	}

	// SIGINT/SIGTERM → graceful drain: stop HTTP, then run deferred engine/DB closes.
	ctx, stopSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopSignals()

	if err := db.InitSqlite(os.Getenv("DB_PATH")); err != nil {
		return errors.Wrap(err, "init sqlite")
	}
	defer db.CloseSqlite()

	writeConn, err := db.OpenWriteConn(os.Getenv("DB_PATH"))
	if err != nil {
		return errors.Wrap(err, "open write conn")
	}
	engine := scores.NewEngine(writeConn, scores.ConfigFromEnv())
	defer func() {
		if err := engine.Close(); err != nil {
			log.Printf("engine close: %v", err)
		}
	}()

	// Default to release mode in production; GIN_MODE=debug still opts back in.
	if os.Getenv("GIN_MODE") == "" {
		gin.SetMode(gin.ReleaseMode)
	}
	router := gin.Default()

	tracker := health.NewTracker()

	// Initialize new streaming server
	log.Printf("Starting streaming server")
	sseEnabled := config.EnvBool("APP_SSE_ENABLED", false)
	sseServer := sse.NewServer(sseEnabled)
	log.Printf("Getting initial scores (mode=%s)", scoringMode)
	initalScores, initialWinners, err := scores.RefreshIncrementalWithWinners(context.Background())
	if err != nil {
		return errors.Wrap(err, "get all initial data")
	}
	log.Printf("Updating initial scores")
	sseServer.UpdateScores(initalScores)
	log.Printf("Sent initial scores")

	snapshotPub, err := publish.NewPublisher(publish.LoadConfigFromEnv(), publish.LoadFeedConfigFromEnv())
	if err != nil {
		return errors.Wrap(err, "init snapshot publisher")
	}
	snapshotPub.PublishOrLog(context.Background(), initalScores, initialWinners)

	// We are streaming current time to clients in the interval 10 seconds
	if sseEnabled {
		go func() {
			for {
				time.Sleep(time.Second * 2)
				now := time.Now().Format("2006-01-02 15:04:05")
				currentTime := fmt.Sprintf("The Current Time Is %v", now)
				log.Println(currentTime)

				// Send current time to clients message channel
				select {
				case sseServer.Message <- sse.Event{Name: "currentTime", Data: currentTime}:
				default:
					log.Printf("Dropped currentTime broadcast (hub busy)")
				}
			}
		}()
	}

	// Score refresh → common fanout (SSE + optional snapshot)
	log.Printf("Starting score update loop (mode=%s refresh_ms=%d)", scoringMode, refreshEvery.Milliseconds())
	a6 := &scores.RefreshCycleCounter{}
	go updateScoresLoop(scoringMode, refreshEvery, sseServer.UpdateScores, snapshotPub, a6, tracker)

	go pollingLoop(engine, tracker)

	adminAddr := os.Getenv("APP_ADMIN_ADDR")
	if adminAddr == "" {
		adminAddr = "127.0.0.1:8124"
	}
	if err := admin.ValidateListenAddr(adminAddr); err != nil {
		return errors.Wrap(err, "APP_ADMIN_ADDR")
	}
	go func() {
		mux := http.NewServeMux()
		mux.Handle("/admin/", &admin.Handler{Engine: engine})
		log.Printf("Admin listener on %s (loopback only)", adminAddr)
		serveAdminListener(adminAddr, mux, http.ListenAndServe, newLoopBackoff(), 0)
	}()

	if !sseEnabled {
		log.Printf("APP_SSE_ENABLED=false; /stream not registered")
	}
	registerPublicRoutes(router, tracker, refreshEvery, sseEnabled, sseServer)

	httpAddr := envOrDefault("APP_HTTP_ADDR", ":8123")
	ln, err := net.Listen("tcp", httpAddr)
	if err != nil {
		return errors.Wrapf(err, "listen %s", httpAddr)
	}
	log.Printf("HTTP listener on %s", httpAddr)
	srv := &http.Server{Handler: router}
	if err := runHTTPServer(ctx, srv, ln, 10*time.Second); err != nil {
		return err
	}
	log.Printf("shutdown: HTTP drained; closing engine and DB")
	return nil
}

// runHTTPServer serves on ln until ctx is done, then gracefully drains in-flight
// requests (bounded by drainTimeout). Returns nil on clean shutdown; returns the
// listener error if Serve fails on its own.
func runHTTPServer(ctx context.Context, srv *http.Server, ln net.Listener, drainTimeout time.Duration) error {
	errCh := make(chan error, 1)
	go func() { errCh <- srv.Serve(ln) }()
	select {
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			return errors.Wrap(err, "HTTP listener")
		}
		return errors.New("HTTP listener stopped unexpectedly")
	case <-ctx.Done():
		log.Printf("shutdown signal received; draining HTTP (timeout %v)", drainTimeout)
		shutCtx, cancel := context.WithTimeout(context.Background(), drainTimeout)
		defer cancel()
		if err := srv.Shutdown(shutCtx); err != nil {
			log.Printf("HTTP shutdown: %v", err)
		}
		<-errCh // Serve has returned (http.ErrServerClosed)
		return nil
	}
}

func pollingLoop(engine *scores.Engine, tracker *health.Tracker) {
	log.Printf("Starting polling loop")
	cfAPIToken := os.Getenv("CLOUDFLARE_API_TOKEN")
	cfClient := cloudflare.NewClient(
		option.WithAPIToken(cfAPIToken),
	)
	cfQueueId := os.Getenv("CLOUDFLARE_QUEUE_ID")
	cfAccountId := os.Getenv("CLOUDFLARE_ACCOUNT_ID")
	// Defaults tuned so cold apply can finish inside the lease and CF acks stay small.
	visibilityMs := envInt("APP_QUEUE_VISIBILITY_MS", 300_000) // 5m
	maxPullBatches := envInt("APP_MAX_PULL_BATCHES", 2)
	// APP_MAX_TX_CLAIMS: 0 = one Queue message per SQLite tx.
	// Default 1000 enables group commit (api/AGENTS.md "Write path"); set 0 to opt out.
	maxTxClaims := envInt("APP_MAX_TX_CLAIMS", 1000)
	// Idle/busy poll cadence: empty → idle, non-empty → busy; errors use backoff only.
	pollIdleMs := envPositiveInt("APP_QUEUE_POLL_MS", 10_000)
	pollBusyMs := envPositiveInt("APP_QUEUE_BUSY_POLL_MS", 1_000)
	poisonLogPath := envOrDefault("APP_POISON_LOG", "./poison.ndjson")
	backoff := newLoopBackoff()
	log.Printf("queue consumer: visibility_ms=%d max_pull_batches=%d max_tx_claims=%d poll_ms=%d busy_poll_ms=%d",
		visibilityMs, maxPullBatches, maxTxClaims, pollIdleMs, pollBusyMs)

	for {
		// Pull capped by APP_MAX_PULL_BATCHES (Q4). Sleep after success; on error backoff only.
		pulledMessages, err := pullMessages(cfClient, cfQueueId, cfAccountId, visibilityMs, maxPullBatches)
		if err != nil {
			log.Printf("pull messages error: %+v", err)
			backoff.sleep(errors.Wrap(err, "pull messages"))
			continue
		}
		tracker.MarkPoll()

		claimBatchMessages, claimBatchErrors := parseMessagesToClaimBatchMessages(pulledMessages)
		if len(claimBatchErrors) > 0 {
			log.Printf("Found %d error(s) parsing messages to claim batch messages", len(claimBatchErrors))
		}

		backedOff := consumePull(context.Background(), engine, poisonLogPath, claimBatchMessages, claimBatchErrors, backoff, maxTxClaims,
			func(acks []queues.MessageAckParamsAck) error {
				return ackMessages(cfClient, cfQueueId, cfAccountId, acks, nil)
			})
		// Either backoff *or* idle/busy sleep — never both.
		if !backedOff {
			time.Sleep(queuePollDelay(len(pulledMessages), pollIdleMs, pollBusyMs))
		}
	}

}

// queuePollDelay picks idle vs busy sleep after a successful pull cycle.
// Non-empty → busy; empty → idle. Callers must not stack this with loopBackoff on errors.
func queuePollDelay(pulledCount, idleMs, busyMs int) time.Duration {
	ms := idleMs
	if pulledCount > 0 {
		ms = busyMs
	}
	return time.Duration(ms) * time.Millisecond
}

// maxQueueAckBatch is the max leases per Cloudflare /ack call. Larger batches have
// been observed to return ackCount=0 even inside the visibility window.
const maxQueueAckBatch = 100

// batchApplier is satisfied by *scores.Engine (and test fakes).
type batchApplier interface {
	ApplyBatch(ctx context.Context, batch []claims.Claim) error
}

// consumePull applies parsed messages, acks successes as each unit commits (api/AGENTS.md "Queue consumer").
// ApplyBatch failures leave leases unacked and trigger backoff (not reset).
// maxTxClaims<=0 keeps one-message-per-tx; positive enables optional group commit.
// Returns true when loopBackoff.sleep ran so the caller can skip idle/busy poll sleep.
func consumePull(
	ctx context.Context,
	applier batchApplier,
	poisonLogPath string,
	claimBatchMessages []ClaimBatchMessage,
	claimBatchErrors []ClaimBatchError,
	backoff *loopBackoff,
	maxTxClaims int,
	ackFn func([]queues.MessageAckParamsAck) error,
) (backedOff bool) {
	flush := func(leases []queues.MessageAckParamsAck) error {
		if len(leases) == 0 {
			return nil
		}
		for i := 0; i < len(leases); i += maxQueueAckBatch {
			end := i + maxQueueAckBatch
			if end > len(leases) {
				end = len(leases)
			}
			chunk := leases[i:end]
			if err := ackFn(chunk); err != nil {
				return err
			}
			log.Printf("acked %d messages", len(chunk))
		}
		return nil
	}

	_, applyFailures, flushErr := planAcksAfterApply(ctx, applier, poisonLogPath, claimBatchMessages, claimBatchErrors, maxTxClaims, flush)
	if flushErr != nil {
		log.Printf("ack messages error: %+v", flushErr)
		backoff.sleep(errors.Wrap(flushErr, "ack messages"))
		return true
	}
	if applyFailures > 0 {
		backoff.sleep(fmt.Errorf("ApplyBatch failed for %d message(s)", applyFailures))
		return true
	}
	backoff.reset()
	return false
}

// planAcksAfterApply: poison-ack parse errors; ApplyBatch (optionally grouped); ack only after commit success (Q5).
// applyFailures counts unrecovered ApplyBatch errors (unacked for redelivery).
// maxTxClaims<=0: one ApplyBatch per Queue message. Positive: group whole messages
// up to the claim cap; on group failure, fall back to per-message ApplyBatch for that group.
// If flush is non-nil, it is invoked after each successful ackable unit (releases leases promptly).
// If flush is nil, ackable leases are accumulated and returned (tests).
func planAcksAfterApply(
	ctx context.Context,
	applier batchApplier,
	poisonLogPath string,
	claimBatchMessages []ClaimBatchMessage,
	claimBatchErrors []ClaimBatchError,
	maxTxClaims int,
	flush func([]queues.MessageAckParamsAck) error,
) (ackLeases []queues.MessageAckParamsAck, applyFailures int, flushErr error) {
	ackLeases = make([]queues.MessageAckParamsAck, 0, len(claimBatchMessages)+len(claimBatchErrors))
	emit := func(leases ...queues.MessageAckParamsAck) error {
		if len(leases) == 0 {
			return nil
		}
		if flush == nil {
			ackLeases = append(ackLeases, leases...)
			return nil
		}
		return flush(leases)
	}

	// Q3: poison-log + ACK deterministic parse failures (siblings continue). Never enter a group.
	poisonAcks := make([]queues.MessageAckParamsAck, 0, len(claimBatchErrors))
	for _, claimBatchError := range claimBatchErrors {
		if err := appendPoisonLog(poisonLogPath, claimBatchError.RawBody, claimBatchError.LeaseID); err != nil {
			log.Printf("poison log write failed for lease %s: %v; raw body: %s", claimBatchError.LeaseID, err, claimBatchError.RawBody)
		}
		poisonAcks = append(poisonAcks, queues.MessageAckParamsAck{LeaseID: cloudflare.String(claimBatchError.LeaseID)})
	}
	if err := emit(poisonAcks...); err != nil {
		return ackLeases, applyFailures, err
	}

	if maxTxClaims <= 0 {
		for _, claimBatchMessage := range claimBatchMessages {
			err := applier.ApplyBatch(ctx, claimBatchMessage.ClaimBatch.Batch)
			if err != nil {
				log.Printf("ApplyBatch failed for lease %s (leaving unacked for redelivery): %+v", claimBatchMessage.LeaseID, err)
				applyFailures++
				continue
			}
			if err := emit(queues.MessageAckParamsAck{LeaseID: cloudflare.String(claimBatchMessage.LeaseID)}); err != nil {
				return ackLeases, applyFailures, err
			}
		}
		return ackLeases, applyFailures, nil
	}

	for _, group := range groupClaimBatchMessages(claimBatchMessages, maxTxClaims) {
		flat := flattenClaimBatches(group)
		err := applier.ApplyBatch(ctx, flat)
		if err == nil {
			groupAcks := make([]queues.MessageAckParamsAck, 0, len(group))
			for _, m := range group {
				groupAcks = append(groupAcks, queues.MessageAckParamsAck{LeaseID: cloudflare.String(m.LeaseID)})
			}
			if err := emit(groupAcks...); err != nil {
				return ackLeases, applyFailures, err
			}
			continue
		}
		log.Printf("group ApplyBatch failed (%d msgs, %d claims); falling back per-message: %+v",
			len(group), len(flat), err)
		for _, m := range group {
			if err := applier.ApplyBatch(ctx, m.ClaimBatch.Batch); err != nil {
				log.Printf("ApplyBatch failed for lease %s (leaving unacked for redelivery): %+v", m.LeaseID, err)
				applyFailures++
				continue
			}
			if err := emit(queues.MessageAckParamsAck{LeaseID: cloudflare.String(m.LeaseID)}); err != nil {
				return ackLeases, applyFailures, err
			}
		}
	}
	return ackLeases, applyFailures, nil
}

// groupClaimBatchMessages packs whole messages in order without splitting.
// A message that alone exceeds maxClaims is emitted as a singleton group.
func groupClaimBatchMessages(msgs []ClaimBatchMessage, maxClaims int) [][]ClaimBatchMessage {
	if maxClaims <= 0 || len(msgs) == 0 {
		return nil
	}
	groups := make([][]ClaimBatchMessage, 0)
	cur := make([]ClaimBatchMessage, 0, 1)
	curClaims := 0
	for _, m := range msgs {
		n := len(m.ClaimBatch.Batch)
		if len(cur) > 0 && curClaims+n > maxClaims {
			groups = append(groups, cur)
			cur = make([]ClaimBatchMessage, 0, 1)
			curClaims = 0
		}
		cur = append(cur, m)
		curClaims += n
	}
	if len(cur) > 0 {
		groups = append(groups, cur)
	}
	return groups
}

func flattenClaimBatches(group []ClaimBatchMessage) []claims.Claim {
	n := 0
	for _, m := range group {
		n += len(m.ClaimBatch.Batch)
	}
	out := make([]claims.Claim, 0, n)
	for _, m := range group {
		out = append(out, m.ClaimBatch.Batch...)
	}
	return out
}

type PulledMessage struct {
	Body    string
	LeaseID string
}

type ClaimBatchMessage struct {
	ClaimBatch ClaimBatch
	LeaseID    string
}

type ClaimBatchError struct {
	Err     error
	LeaseID string
	RawBody string
}

func pullMessages(
	cfClient *cloudflare.Client,
	queueID, accountID string,
	visibilityMs, maxNonEmptyBatches int,
) ([]PulledMessage, error) {
	if maxNonEmptyBatches <= 0 {
		maxNonEmptyBatches = 10
	}
	if visibilityMs <= 0 {
		visibilityMs = 60000
	}
	cachedMessages := make([]PulledMessage, 0)
	nonEmptyPulls := 0
	// Pull until empty response OR APP_MAX_PULL_BATCHES non-empty pulls (Q4).
	// cloudflare-go types result as MessagePullResponse{Messages, MessageBacklogCount}
	// (object-shaped; pre-v4.5.0 wrongly typed result as []).
	for {
		result, err := cfClient.Queues.Messages.Pull(context.Background(), queueID, queues.MessagePullParams{
			AccountID:           cloudflare.F(accountID),
			BatchSize:           cloudflare.F(float64(100)),
			VisibilityTimeoutMs: cloudflare.F(float64(visibilityMs)),
		})
		if err != nil {
			return nil, errors.Wrap(err, "send pull message request")
		}

		n := len(result.Messages)
		log.Printf("pulled %d messages (backlog=%d)", n, int64(result.MessageBacklogCount))

		if n == 0 {
			break
		}

		nonEmptyPulls++
		for _, msg := range result.Messages {
			body, err := normalizeQueueMessageBody(json.RawMessage(msg.Body))
			if err != nil {
				// Keep lease; parse step will poison-ack empty/invalid bodies.
				body = msg.Body
			}
			cachedMessages = append(cachedMessages, PulledMessage{
				Body:    body,
				LeaseID: msg.LeaseID,
			})
		}
		if nonEmptyPulls >= maxNonEmptyBatches {
			break
		}
	}
	return cachedMessages, nil
}

// normalizeQueueMessageBody accepts CF pull bodies that are either a JSON object
// or a JSON string wrapping the object (Workers QUEUE.send(JSON.stringify(...))).
func normalizeQueueMessageBody(raw json.RawMessage) (string, error) {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 {
		return "", errors.New("empty queue message body")
	}
	if raw[0] == '"' {
		var s string
		if err := json.Unmarshal(raw, &s); err != nil {
			return "", errors.Wrap(err, "unwrap string-encoded queue body")
		}
		return s, nil
	}
	return string(raw), nil
}

func parseMessagesToClaimBatchMessages(messages []PulledMessage) ([]ClaimBatchMessage, []ClaimBatchError) {
	// Q2: capacity prealloc only — never make(..., len)+append (creates empty LeaseIDs).
	claimBatchMessages := make([]ClaimBatchMessage, 0, len(messages))
	claimBatchErrors := make([]ClaimBatchError, 0)
	for _, m := range messages {
		var claimBatch ClaimBatch

		body := m.Body
		err := json.Unmarshal([]byte(body), &claimBatch)
		if err != nil {
			// Second chance: body itself may still be a JSON string (double-encoded).
			var inner string
			if err2 := json.Unmarshal([]byte(body), &inner); err2 == nil && inner != body {
				err = json.Unmarshal([]byte(inner), &claimBatch)
				if err == nil {
					claimBatchMessages = append(claimBatchMessages, ClaimBatchMessage{
						ClaimBatch: claimBatch,
						LeaseID:    m.LeaseID,
					})
					continue
				}
			}
			claimBatchErrors = append(claimBatchErrors, ClaimBatchError{
				Err:     err,
				LeaseID: m.LeaseID,
				RawBody: m.Body,
			})
			continue
		}

		claimBatchMessages = append(claimBatchMessages, ClaimBatchMessage{
			ClaimBatch: claimBatch,
			LeaseID:    m.LeaseID,
		})
	}

	return claimBatchMessages, claimBatchErrors
}

type poisonLogLine struct {
	Raw   string `json:"raw"`
	Lease string `json:"lease"`
	Ts    string `json:"ts"`
}

// defaultPoisonLogMaxBytes caps poison-log growth (10 MiB). Override with
// APP_POISON_LOG_MAX_BYTES; <=0 disables rotation.
const defaultPoisonLogMaxBytes = 10 << 20

func appendPoisonLog(path, raw, lease string) error {
	maxBytes := int64(envInt("APP_POISON_LOG_MAX_BYTES", defaultPoisonLogMaxBytes))
	return appendPoisonLogCapped(path, raw, lease, maxBytes)
}

// appendPoisonLogCapped rotates one-deep (path → path+".1", overwriting the
// previous rotation) once the log reaches maxBytes, then appends. Poison lines
// are diagnostics; an unbounded file on a small VM is the worse failure mode.
// Rotation failure is logged and the append proceeds — never drop the line.
func appendPoisonLogCapped(path, raw, lease string, maxBytes int64) error {
	if maxBytes > 0 {
		if fi, err := os.Stat(path); err == nil && fi.Size() >= maxBytes {
			if err := os.Rename(path, path+".1"); err != nil {
				log.Printf("poison log rotate failed (appending anyway): %v", err)
			}
		}
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return errors.Wrap(err, "open poison log")
	}
	defer f.Close()

	line, err := json.Marshal(poisonLogLine{
		Raw:   raw,
		Lease: lease,
		Ts:    time.Now().UTC().Format(time.RFC3339Nano),
	})
	if err != nil {
		return errors.Wrap(err, "marshal poison log line")
	}
	if _, err := f.Write(append(line, '\n')); err != nil {
		return errors.Wrap(err, "write poison log line")
	}
	return nil
}

type ClaimBatch struct {
	Batch        []claims.Claim `json:"batch"`
	WorkerTimeMs int64          `json:"workerTimestamp"`
	WorkerId     string         `json:"workerId"`
}

func ackMessages(
	cfClient *cloudflare.Client,
	cfQueueId, cfAccountId string,
	successfulLeaseIds []queues.MessageAckParamsAck,
	errorLeaseIds []queues.MessageAckParamsRetry,
) error {
	if len(successfulLeaseIds) == 0 && len(errorLeaseIds) == 0 {
		return nil
	}
	// Chunk acks; attach retries only on the first request (callers usually pass nil retries).
	for i := 0; i < len(successfulLeaseIds) || i == 0; i += maxQueueAckBatch {
		var ackChunk []queues.MessageAckParamsAck
		if len(successfulLeaseIds) > 0 {
			end := i + maxQueueAckBatch
			if end > len(successfulLeaseIds) {
				end = len(successfulLeaseIds)
			}
			ackChunk = successfulLeaseIds[i:end]
		}
		var retryChunk []queues.MessageAckParamsRetry
		if i == 0 {
			retryChunk = errorLeaseIds
		}
		if len(ackChunk) == 0 && len(retryChunk) == 0 {
			break
		}

		ackParams := queues.MessageAckParams{
			AccountID: cloudflare.F(cfAccountId),
			Acks:      cloudflare.F(ackChunk),
			Retries:   cloudflare.F(retryChunk),
		}
		ackResponse, err := cfClient.Queues.Messages.Ack(context.Background(), cfQueueId, ackParams)
		if err != nil {
			return errors.Wrap(err, "send ack message request")
		}
		ackWant := len(ackChunk)
		retryWant := len(retryChunk)
		ackGot := int(ackResponse.AckCount)
		retryGot := int(ackResponse.RetryCount)
		if ackGot != ackWant || retryGot != retryWant || len(ackResponse.Warnings) > 0 {
			log.Printf("ack incomplete: want=%d ackCount=%d retryWant=%d retryCount=%d warnings=%v",
				ackWant, ackGot, retryWant, retryGot, ackResponse.Warnings)
		}
		if len(successfulLeaseIds) == 0 {
			break
		}
		if i+maxQueueAckBatch >= len(successfulLeaseIds) {
			break
		}
	}
	return nil
}

// parseScoringMode returns the scoring mode. Empty → incremental (Phase 4 default).
// fullscan and other values are rejected.
func parseScoringMode(raw string) (string, error) {
	raw = strings.TrimSpace(strings.ToLower(raw))
	if raw == "" {
		return "incremental", nil
	}
	switch raw {
	case "incremental":
		return raw, nil
	case "fullscan":
		return "", errors.New("APP_SCORING_MODE=fullscan removed in Phase 4 (DuckDB gone); use incremental")
	default:
		return "", errors.Newf("invalid APP_SCORING_MODE=%q (want incremental)", raw)
	}
}

// parseRefreshMS parses APP_REFRESH_MS. Empty → 10s.
func parseRefreshMS(raw string) (time.Duration, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 10 * time.Second, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 {
		return 0, errors.Newf("invalid APP_REFRESH_MS=%q (want positive integer ms)", raw)
	}
	return time.Duration(n) * time.Millisecond, nil
}

// fanoutScores is the common post-refresh path (SSE + snapshot publisher + A6 counter).
// winners is the physical walk from the same refresh as data; publish skips a second scores_* scan.
func fanoutScores(updateScoreFunc func(claims.ScoreData), snapshotPub *publish.Publisher, a6 *scores.RefreshCycleCounter, data claims.ScoreData, winners []scores.WindowTerritoryWinner) {
	updateScoreFunc(data)
	snapshotPub.PublishOrLog(context.Background(), data, winners)
	if a6 != nil {
		a6.OnSuccessfulRefresh(context.Background())
	}
}

// Goroutine to periodically refresh ScoreData from scores_* and fan out to SSE + snapshot.
func updateScoresLoop(mode string, refreshEvery time.Duration, updateScoreFunc func(claims.ScoreData), snapshotPub *publish.Publisher, a6 *scores.RefreshCycleCounter, tracker *health.Tracker) {
	if mode != "incremental" {
		// Do not Fatalf from this goroutine — exit the loop and keep the process up (A6e).
		log.Printf("updateScoresLoop: unsupported mode %q; refresh goroutine exiting", mode)
		return
	}
	updateScoresLoopIncremental(refreshEvery, updateScoreFunc, snapshotPub, a6, tracker)
}

func updateScoresLoopIncremental(refreshEvery time.Duration, updateScoreFunc func(claims.ScoreData), snapshotPub *publish.Publisher, a6 *scores.RefreshCycleCounter, tracker *health.Tracker) {
	backoff := newLoopBackoff()
	var currentScores claims.ScoreData
	var currentWinners []scores.WindowTerritoryWinner
	for {
		next, winners, err := scores.RefreshIncrementalWithWinners(context.Background())
		if err != nil {
			backoff.sleep(errors.Wrap(err, "incremental refresh bootstrap"))
			continue
		}
		currentScores = next
		currentWinners = winners
		backoff.reset()
		tracker.MarkRefresh()
		break
	}

	for {
		time.Sleep(refreshEvery)
		next, winners, err := scores.RefreshIncrementalWithWinners(context.Background())
		if err != nil {
			backoff.sleep(errors.Wrap(err, "incremental refresh"))
			continue // retain last successful state — no fanout
		}
		backoff.reset()
		tracker.MarkRefresh()
		currentScores = next
		currentWinners = winners
		log.Printf("Updating scores (incremental)")
		fanoutScores(updateScoreFunc, snapshotPub, a6, currentScores, currentWinners)
	}
}
