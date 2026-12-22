package publish

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"sean.lane.sh/api/claims"
	"sean.lane.sh/api/db"
	"sean.lane.sh/api/events"
)

func TestNotifyFeedPostsBearerAndBody(t *testing.T) {
	var gotAuth string
	var gotBody feedPayload
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		b, _ := io.ReadAll(r.Body)
		if err := json.Unmarshal(b, &gotBody); err != nil {
			t.Errorf("unmarshal: %v", err)
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()

	NotifyFeed(
		FeedConfig{URL: srv.URL, Token: "sekrit"},
		1_700_000_000_000,
		[]events.Event{{Kind: "flip", TimeMs: 1, ID: "US"}},
		[]Recent{{Name: "alice", TimeMs: 2}},
	)

	if gotAuth != "Bearer sekrit" {
		t.Fatalf("auth=%q", gotAuth)
	}
	if gotBody.Type != "feed" || gotBody.GeneratedAtMs != 1_700_000_000_000 {
		t.Fatalf("body=%+v", gotBody)
	}
	if len(gotBody.Events) != 1 || gotBody.Events[0].Kind != "flip" {
		t.Fatalf("events=%+v", gotBody.Events)
	}
	if len(gotBody.Recents) != 1 || gotBody.Recents[0].Name != "alice" {
		t.Fatalf("recents=%+v", gotBody.Recents)
	}
}

func TestNotifyFeedNoopWhenUnconfigured(t *testing.T) {
	NotifyFeed(FeedConfig{}, 1, nil, nil) // must not panic
}

func newTestPublisher(t *testing.T, enabled bool, putStatus int, feed http.HandlerFunc) *Publisher {
	t.Helper()
	if err := db.InitSqlite(filepath.Join(t.TempDir(), "notify.db")); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.CloseSqlite() })

	s3Srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		w.WriteHeader(putStatus)
	}))
	t.Cleanup(s3Srv.Close)
	feedSrv := httptest.NewServer(feed)
	t.Cleanup(feedSrv.Close)

	p, err := NewPublisher(
		Config{Enabled: enabled, Endpoint: s3Srv.URL, AccessKey: "test", SecretKey: "test", Bucket: "state", Key: defaultStateKey},
		FeedConfig{URL: feedSrv.URL, Token: "sekrit"},
	)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestPublishReturnsBeforeFeedNotifyFinishes(t *testing.T) {
	const feedDelay = 500 * time.Millisecond
	finished := make(chan struct{})
	p := newTestPublisher(t, true, http.StatusOK, func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(feedDelay)
		close(finished)
	})

	if err := p.Publish(context.Background(), claims.ScoreData{}, nil); err != nil {
		t.Fatal(err)
	}
	select {
	case <-finished:
		t.Fatal("Publish waited for the feed notify")
	default:
	}
	select {
	case <-finished:
	case <-time.After(5 * time.Second):
		t.Fatal("feed was never notified after a successful PUT")
	}
}

func TestPublishSkipsFeedNotify(t *testing.T) {
	cases := []struct {
		name      string
		enabled   bool
		putStatus int
		wantErr   bool
	}{
		{name: "put fails", enabled: true, putStatus: http.StatusForbidden, wantErr: true},
		{name: "disabled", enabled: false, putStatus: http.StatusOK, wantErr: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			notified := make(chan struct{}, 1)
			p := newTestPublisher(t, tc.enabled, tc.putStatus, func(w http.ResponseWriter, r *http.Request) {
				notified <- struct{}{}
			})
			err := p.Publish(context.Background(), claims.ScoreData{}, nil)
			if (err != nil) != tc.wantErr {
				t.Fatalf("err=%v wantErr=%v", err, tc.wantErr)
			}
			select {
			case <-notified:
				t.Fatal("feed must not be notified")
			case <-time.After(100 * time.Millisecond):
			}
		})
	}
}
