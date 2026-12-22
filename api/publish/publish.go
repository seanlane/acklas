package publish

import (
	"bytes"
	"context"
	"encoding/json"
	"log"
	"os"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/cockroachdb/errors"
	"sean.lane.sh/api/claims"
	"sean.lane.sh/api/config"
	"sean.lane.sh/api/db"
	"sean.lane.sh/api/events"
	"sean.lane.sh/api/scores"
	"zombiezen.com/go/sqlite"
	"zombiezen.com/go/sqlite/sqlitex"
)

const (
	schemaVersion   = 2
	defaultStateKey = "unified-state.json"
)

// Recent is the snapshot recents row — only these fields.
type Recent struct {
	Name    string  `json:"name"`
	Country string  `json:"country"`
	Region  string  `json:"region"`
	Colo    string  `json:"colo"`
	TimeMs  float64 `json:"time_ms"`
	IP      string  `json:"ip"`
}

// Snapshot is unified-state.json schema_version 2.
type Snapshot struct {
	SchemaVersion int              `json:"schema_version"`
	GeneratedAtMs int64            `json:"generated_at_ms"`
	Scores        claims.ScoreData `json:"scores"`
	Recents       []Recent         `json:"recents"`
	Events        []events.Event   `json:"events"`
}

// Config holds R2/S3 publisher settings.
type Config struct {
	Enabled   bool
	Endpoint  string
	AccessKey string
	SecretKey string
	Bucket    string
	Key       string
}

// LoadConfigFromEnv reads APP_SNAPSHOT_* / S3_* / STATE_* (disabled by default).
func LoadConfigFromEnv() Config {
	enabled := config.EnvBool("APP_SNAPSHOT_ENABLED", false)
	key := os.Getenv("STATE_KEY")
	if key == "" {
		key = defaultStateKey
	}
	return Config{
		Enabled:   enabled,
		Endpoint:  os.Getenv("S3_ENDPOINT"),
		AccessKey: os.Getenv("S3_ACCESS_KEY_ID"),
		SecretKey: os.Getenv("S3_SECRET_ACCESS_KEY"),
		Bucket:    os.Getenv("STATE_BUCKET"),
		Key:       key,
	}
}

// Publisher PUTs snapshots to R2/S3. Nil-safe when disabled.
type Publisher struct {
	cfg    Config
	feed   FeedConfig
	client *s3.Client
}

// NewPublisher returns a publisher. When cfg.Enabled is false, no S3 client is created.
// feed may be empty (live feed notify skipped).
func NewPublisher(cfg Config, feed FeedConfig) (*Publisher, error) {
	p := &Publisher{cfg: cfg, feed: feed}
	if !cfg.Enabled {
		return p, nil
	}
	if cfg.Endpoint == "" || cfg.AccessKey == "" || cfg.SecretKey == "" || cfg.Bucket == "" {
		return nil, errors.New("APP_SNAPSHOT_ENABLED requires S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, STATE_BUCKET")
	}
	p.client = s3.New(s3.Options{
		BaseEndpoint: aws.String(cfg.Endpoint),
		Region:       "auto",
		Credentials:  credentials.NewStaticCredentialsProvider(cfg.AccessKey, cfg.SecretKey, ""),
		UsePathStyle: true,
	})
	return p, nil
}

// Publish builds and uploads a snapshot. No-op when disabled.
// winners, when non-nil, is the refresh walk already used to build scores.
// A nil list falls back to a second scores_* walk inside the snapshot tx.
func (p *Publisher) Publish(ctx context.Context, scoreData claims.ScoreData, winners []scores.WindowTerritoryWinner) error {
	if p == nil || !p.cfg.Enabled {
		return nil
	}
	snap, err := buildSnapshot(ctx, scoreData, time.Now().UnixMilli(), winners)
	if err != nil {
		return err
	}
	body, err := json.Marshal(snap)
	if err != nil {
		return errors.Wrap(err, "marshal snapshot")
	}
	_, err = p.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:       aws.String(p.cfg.Bucket),
		Key:          aws.String(p.cfg.Key),
		Body:         bytes.NewReader(body),
		ContentType:  aws.String("application/json"),
		CacheControl: aws.String("public, max-age=15"),
	})
	if err != nil {
		return errors.Wrap(err, "put snapshot")
	}
	// After CDN write succeeds — wake feed hub (best-effort). Off the refresh goroutine so a
	// slow hub cannot delay the next refresh; shutdown may drop an in-flight notify.
	go NotifyFeed(p.feed, snap.GeneratedAtMs, snap.Events, snap.Recents)
	return nil
}

// PublishOrLog publishes and logs failures without propagating (refresh path).
func (p *Publisher) PublishOrLog(ctx context.Context, scoreData claims.ScoreData, winners []scores.WindowTerritoryWinner) {
	if err := p.Publish(ctx, scoreData, winners); err != nil {
		log.Printf("snapshot publish failed (will retry next refresh): %+v", err)
	}
}

// BuildSnapshot assembles schema_version 2 JSON: scores + recents + events.
// It walks scores_* for flips. Callers that already walked during refresh should
// use buildSnapshot with that list so publish does not scan again.
func BuildSnapshot(ctx context.Context, scoreData claims.ScoreData, generatedAtMs int64) (Snapshot, error) {
	return buildSnapshot(ctx, scoreData, generatedAtMs, nil)
}

func buildSnapshot(ctx context.Context, scoreData claims.ScoreData, generatedAtMs int64, winners []scores.WindowTerritoryWinner) (Snapshot, error) {
	conn, err := db.OpenPublisherWriteConn()
	if err != nil {
		return Snapshot{}, errors.Wrap(err, "open publisher write conn")
	}
	defer conn.Close()

	if err := sqlitex.ExecuteTransient(conn, "BEGIN IMMEDIATE;", nil); err != nil {
		return Snapshot{}, errors.Wrap(err, "begin snapshot build")
	}
	committed := false
	defer func() {
		if !committed {
			_ = sqlitex.ExecuteTransient(conn, "ROLLBACK;", nil)
		}
	}()

	if winners == nil {
		var err error
		winners, err = scores.ListTerritoryWinnersOnConn(conn)
		if err != nil {
			return Snapshot{}, err
		}
	}
	evWinners := make([]events.TerritoryWinner, 0, len(winners))
	for _, w := range winners {
		evWinners = append(evWinners, events.TerritoryWinner{
			Window:    w.Window,
			Ttype:     w.Ttype,
			Territory: w.Territory,
			Name:      w.Name,
		})
	}
	if err := events.RecordFlips(conn, generatedAtMs, evWinners); err != nil {
		return Snapshot{}, err
	}
	evts, err := events.PruneAndLoadOnConn(conn, generatedAtMs)
	if err != nil {
		return Snapshot{}, err
	}
	cutoffMs := float64(generatedAtMs - 86_400_000)
	if err := pruneClaimLogOnConn(conn, cutoffMs); err != nil {
		return Snapshot{}, err
	}
	recents, err := loadRecentsOnConn(conn, cutoffMs)
	if err != nil {
		return Snapshot{}, err
	}
	if err := sqlitex.ExecuteTransient(conn, "COMMIT;", nil); err != nil {
		return Snapshot{}, errors.Wrap(err, "commit snapshot build")
	}
	committed = true
	_ = ctx

	return Snapshot{
		SchemaVersion: schemaVersion,
		GeneratedAtMs: generatedAtMs,
		Scores:        scoreData,
		Recents:       recents,
		Events:        evts,
	}, nil
}

// LoadRecents returns the latest 100 applied claims within 24h from claim_log, with IPv4 masked.
func LoadRecents(ctx context.Context, nowMs int64) ([]Recent, error) {
	pool := db.GetSqlitePool()
	conn, err := pool.Take(ctx)
	if err != nil {
		return nil, errors.Wrap(err, "take sqlite conn")
	}
	defer pool.Put(conn)
	return loadRecentsOnConn(conn, float64(nowMs-86_400_000))
}

func pruneClaimLogOnConn(conn *sqlite.Conn, cutoffMs float64) error {
	err := sqlitex.ExecuteTransient(conn, `DELETE FROM claim_log WHERE time_ms <= ?;`, &sqlitex.ExecOptions{
		Args: []any{cutoffMs},
	})
	return errors.Wrap(err, "prune claim_log")
}

func loadRecentsOnConn(conn *sqlite.Conn, cutoffMs float64) ([]Recent, error) {
	var out []Recent
	err := sqlitex.ExecuteTransient(conn, `
SELECT name, IFNULL(country,''), IFNULL(region,''), IFNULL(colo,''), time_ms, ip
FROM claim_log
WHERE time_ms > ?
ORDER BY time_ms DESC, id DESC
LIMIT 100;`, &sqlitex.ExecOptions{
		Args: []any{cutoffMs},
		ResultFunc: func(stmt *sqlite.Stmt) error {
			out = append(out, Recent{
				Name:    stmt.ColumnText(0),
				Country: stmt.ColumnText(1),
				Region:  stmt.ColumnText(2),
				Colo:    stmt.ColumnText(3),
				TimeMs:  stmt.ColumnFloat(4),
				IP:      claims.MaskIP(stmt.ColumnText(5)),
			})
			return nil
		},
	})
	if err != nil {
		return nil, errors.Wrap(err, "query recents")
	}
	if out == nil {
		out = []Recent{}
	}
	return out, nil
}

// MaskIP is claims.MaskIP. Kept as a thin alias for existing callers/tests.
func MaskIP(ip string) string { return claims.MaskIP(ip) }
