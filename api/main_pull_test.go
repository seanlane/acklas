package main

import (
	"encoding/json"
	"testing"

	"github.com/cloudflare/cloudflare-go/v7/queues"
)

// Real Cloudflare Queues pull response: result is an object with messages[].
const realCFPullResponseJSON = `{
  "success": true,
  "errors": [],
  "messages": [],
  "result": {
    "message_backlog_count": 5,
    "messages": [
      {
        "id": "b01b5594f784d0165c2985833f5660dd",
        "attempts": 1,
        "body": "{\"batch\":[{\"ip\":\"1.1.1.1\",\"name\":\"fixpull\",\"time_ms\":1}],\"workerTimestamp\":1,\"workerId\":\"w1\"}",
        "lease_id": "lease-abc",
        "metadata": {"CF-Content-Type": "json"},
        "timestamp_ms": 1710950954154
      },
      {
        "id": "c02c6695f885e1276d3096944g6771ee",
        "attempts": 2,
        "body": "{\"batch\":[{\"ip\":\"2.2.2.2\",\"name\":\"b\",\"time_ms\":2}],\"workerTimestamp\":2,\"workerId\":\"w2\"}",
        "lease_id": "lease-def",
        "timestamp_ms": 1710950954155
      }
    ]
  }
}`

func TestMessagePullResponseEnvelope_ObjectShapedResult(t *testing.T) {
	var env queues.MessagePullResponseEnvelope
	if err := json.Unmarshal([]byte(realCFPullResponseJSON), &env); err != nil {
		t.Fatalf("unmarshal MessagePullResponseEnvelope: %v", err)
	}
	if !bool(env.Success) {
		t.Fatalf("success=%v want true", env.Success)
	}
	if env.Result.MessageBacklogCount != 5 {
		t.Fatalf("backlog=%v want 5", env.Result.MessageBacklogCount)
	}
	if len(env.Result.Messages) != 2 {
		t.Fatalf("messages=%d want 2", len(env.Result.Messages))
	}
	if env.Result.Messages[0].LeaseID != "lease-abc" || env.Result.Messages[0].Body == "" {
		t.Fatalf("message[0] unexpected: %+v", env.Result.Messages[0])
	}
	if env.Result.Messages[1].LeaseID != "lease-def" {
		t.Fatalf("message[1] lease=%q want lease-def", env.Result.Messages[1].LeaseID)
	}
}

// Regression: old cloudflare-go typed pull result as []MessagePullResponse.
// Unmarshaling the real object-shaped result into that array type must not
// silently yield usable messages (it errors or empties — never a false positive).
func TestCFQueuePullResponse_SDKArrayResultDoesNotParseObject(t *testing.T) {
	type sdkWrongEnvelope struct {
		Success bool                                `json:"success"`
		Result  []queues.MessagePullResponseMessage `json:"result"`
	}

	var wrong sdkWrongEnvelope
	err := json.Unmarshal([]byte(realCFPullResponseJSON), &wrong)
	if err == nil && len(wrong.Result) > 0 {
		t.Fatalf("SDK-shaped []result unexpectedly parsed %d messages from object result", len(wrong.Result))
	}
	if err == nil && len(wrong.Result) == 0 {
		// encoding/json rejects object→slice; if a future decoder soft-fails to empty,
		// that empty slice is exactly the production bug (lease without ingest).
		t.Log("SDK-shaped []result unmarshaled to empty slice (silent empty pull bug shape)")
		return
	}
	if err == nil {
		t.Fatal("expected unmarshal error or empty result for object→[] mismatch")
	}
}

func TestMessagePullResponseEnvelope_EmptyBatch(t *testing.T) {
	raw := `{"success":true,"errors":[],"result":{"message_backlog_count":0,"messages":[]}}`
	var env queues.MessagePullResponseEnvelope
	if err := json.Unmarshal([]byte(raw), &env); err != nil {
		t.Fatal(err)
	}
	if len(env.Result.Messages) != 0 || env.Result.MessageBacklogCount != 0 {
		t.Fatalf("unexpected empty result: %+v", env.Result)
	}
}

func TestNormalizeQueueMessageBody_StringAndObject(t *testing.T) {
	obj := json.RawMessage(`{"batch":[]}`)
	got, err := normalizeQueueMessageBody(obj)
	if err != nil || got != `{"batch":[]}` {
		t.Fatalf("object body: got %q err=%v", got, err)
	}
	wrapped := json.RawMessage(`"{\"batch\":[]}"`)
	got, err = normalizeQueueMessageBody(wrapped)
	if err != nil || got != `{"batch":[]}` {
		t.Fatalf("string body: got %q err=%v", got, err)
	}
}
