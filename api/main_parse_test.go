package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseMessagesToClaimBatchMessages_T1_NoEmptyLeases(t *testing.T) {
	messages := []PulledMessage{
		{Body: `{"batch":[{"ip":"1.1.1.1","name":"a","time_ms":1}],"workerTimestamp":1,"workerId":"w1"}`, LeaseID: "lease-1"},
		{Body: `{"batch":[{"ip":"2.2.2.2","name":"b","time_ms":2}],"workerTimestamp":2,"workerId":"w2"}`, LeaseID: "lease-2"},
		{Body: `{"batch":[{"ip":"3.3.3.3","name":"c","time_ms":3}],"workerTimestamp":3,"workerId":"w3"}`, LeaseID: "lease-3"},
	}

	got, errs := parseMessagesToClaimBatchMessages(messages)
	if len(errs) != 0 {
		t.Fatalf("unexpected parse errors: %+v", errs)
	}
	if len(got) != len(messages) {
		t.Fatalf("got %d messages, want %d (zero-value prealloc regression)", len(got), len(messages))
	}
	for i, m := range got {
		if m.LeaseID == "" {
			t.Fatalf("message %d has empty LeaseID", i)
		}
		if m.LeaseID != messages[i].LeaseID {
			t.Fatalf("message %d LeaseID=%q want %q", i, m.LeaseID, messages[i].LeaseID)
		}
		if len(m.ClaimBatch.Batch) != 1 {
			t.Fatalf("message %d batch len=%d want 1", i, len(m.ClaimBatch.Batch))
		}
	}
}

func TestParseMessagesToClaimBatchMessages_MalformedSiblingContinues(t *testing.T) {
	messages := []PulledMessage{
		{Body: `not-json`, LeaseID: "bad-lease"},
		{Body: `{"batch":[{"ip":"1.1.1.1","name":"ok","time_ms":1}],"workerTimestamp":1,"workerId":"w1"}`, LeaseID: "good-lease"},
	}

	got, errs := parseMessagesToClaimBatchMessages(messages)
	if len(errs) != 1 {
		t.Fatalf("want 1 parse error, got %d (%+v)", len(errs), errs)
	}
	if errs[0].LeaseID != "bad-lease" {
		t.Fatalf("error lease=%q want bad-lease", errs[0].LeaseID)
	}
	if errs[0].RawBody != "not-json" {
		t.Fatalf("raw body not preserved: %q", errs[0].RawBody)
	}
	if len(got) != 1 || got[0].LeaseID != "good-lease" {
		t.Fatalf("valid sibling not preserved: %+v", got)
	}
}

func TestAppendPoisonLog_WritesNDJSON(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "poison.ndjson")

	if err := appendPoisonLog(path, `{"bad":true}`, "lease-x"); err != nil {
		t.Fatal(err)
	}
	if err := appendPoisonLog(path, "again", "lease-y"); err != nil {
		t.Fatal(err)
	}

	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) != 2 {
		t.Fatalf("want 2 ndjson lines, got %d: %q", len(lines), data)
	}
	var first poisonLogLine
	if err := json.Unmarshal([]byte(lines[0]), &first); err != nil {
		t.Fatal(err)
	}
	if first.Lease != "lease-x" || first.Raw != `{"bad":true}` || first.Ts == "" {
		t.Fatalf("unexpected poison line: %+v", first)
	}
}

func TestAppendPoisonLog_FailurePath(t *testing.T) {
	// Directory path cannot be opened as a file → write fails; callers must still ACK.
	err := appendPoisonLog(t.TempDir(), "raw", "lease-z")
	if err == nil {
		t.Fatal("expected error writing poison log to a directory path")
	}
}

func TestParseMessagesToClaimBatchMessages_StringEncodedBody(t *testing.T) {
	// Workers historically QUEUE.send(JSON.stringify(envelope)); CF HTTP pull
	// returns that as a JSON string value in body.
	inner := `{"batch":[{"ip":"203.0.113.5","name":"fixpull","asn":64500,"colo":"DEN","country":"US","region":"US-CO","metro":"751","city":"Denver","time_ms":1700000000000}],"workerTimestamp":1700000000000,"workerId":"w1"}`
	encoded, err := json.Marshal(inner)
	if err != nil {
		t.Fatal(err)
	}
	messages := []PulledMessage{
		{Body: string(encoded), LeaseID: "lease-str"},
		{Body: inner, LeaseID: "lease-obj"},
	}
	got, errs := parseMessagesToClaimBatchMessages(messages)
	if len(errs) != 0 {
		t.Fatalf("unexpected errors: %+v", errs)
	}
	if len(got) != 2 {
		t.Fatalf("got %d want 2", len(got))
	}
	if got[0].ClaimBatch.Batch[0].Name != "fixpull" || got[0].ClaimBatch.Batch[0].Colo != "DEN" {
		t.Fatalf("string-encoded claim: %+v", got[0].ClaimBatch.Batch[0])
	}
	if got[1].ClaimBatch.Batch[0].Name != "fixpull" {
		t.Fatalf("object claim: %+v", got[1].ClaimBatch.Batch[0])
	}
}
