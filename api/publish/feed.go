package publish

import (
	"bytes"
	"context"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"time"

	"sean.lane.sh/api/events"
)

// FeedConfig is the optional live-feed Worker publish hook (DO fan-out).
type FeedConfig struct {
	URL   string
	Token string
}

// LoadFeedConfigFromEnv reads APP_FEED_URL + APP_FEED_TOKEN (disabled when URL empty).
// URL should be the full publish endpoint, e.g. https://feed.dev.acklas.com/publish
func LoadFeedConfigFromEnv() FeedConfig {
	return FeedConfig{
		URL:   os.Getenv("APP_FEED_URL"),
		Token: os.Getenv("APP_FEED_TOKEN"),
	}
}

type feedPayload struct {
	Type          string         `json:"type"`
	GeneratedAtMs int64          `json:"generated_at_ms"`
	Events        []events.Event `json:"events"`
	Recents       []Recent       `json:"recents"`
}

// NotifyFeed pushes the latest feed arrays to the Worker. It blocks for up to 3s, so
// Publish runs it in a goroutine. Failures are logged; snapshot publish must not fail
// because of the feed path.
func NotifyFeed(cfg FeedConfig, generatedAtMs int64, evts []events.Event, recents []Recent) {
	if cfg.URL == "" || cfg.Token == "" {
		return
	}
	if evts == nil {
		evts = []events.Event{}
	}
	if recents == nil {
		recents = []Recent{}
	}
	body, err := json.Marshal(feedPayload{
		Type:          "feed",
		GeneratedAtMs: generatedAtMs,
		Events:        evts,
		Recents:       recents,
	})
	if err != nil {
		log.Printf("feed notify marshal: %+v", err)
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cfg.URL, bytes.NewReader(body))
	if err != nil {
		log.Printf("feed notify request: %+v", err)
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+cfg.Token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		log.Printf("feed notify post: %+v", err)
		return
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		log.Printf("feed notify status %d", res.StatusCode)
	}
}
