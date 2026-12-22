package main

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/cloudflare/cloudflare-go/v7/queues"
	"sean.lane.sh/api/claims"
)

// cloudflare-go v4 typed Warnings as []string and dropped the lease→reason map.
// v7.16 restores map[string]string — keep this so we notice if the SDK regresses.
func TestMessageAckResponse_WarningsMap(t *testing.T) {
	raw := `{
		"ackCount": 1,
		"retryCount": 0,
		"warnings": {"lease-a": "lease expired"}
	}`
	var resp queues.MessageAckResponse
	if err := json.Unmarshal([]byte(raw), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if resp.AckCount != 1 || resp.RetryCount != 0 {
		t.Fatalf("counts ack=%v retry=%v", resp.AckCount, resp.RetryCount)
	}
	if got := resp.Warnings["lease-a"]; got != "lease expired" {
		t.Fatalf("warnings=%v want lease-a=lease expired", resp.Warnings)
	}
}

type failByIndexApplier struct {
	failAt map[int]bool
	idx    int
	calls  int
}

func (f *failByIndexApplier) ApplyBatch(ctx context.Context, batch []claims.Claim) error {
	_ = ctx
	_ = batch
	i := f.idx
	f.idx++
	f.calls++
	if f.failAt[i] {
		return errors.New("boom")
	}
	return nil
}

func TestPlanAcksAfterApply_SuccessAcks(t *testing.T) {
	poison := filepath.Join(t.TempDir(), "poison.ndjson")
	applier := &failByIndexApplier{failAt: map[int]bool{}}
	msgs := []ClaimBatchMessage{
		{LeaseID: "L1", ClaimBatch: ClaimBatch{Batch: []claims.Claim{{Ip: "1.1.1.1", Name: "a", TimeMs: 1}}}},
		{LeaseID: "L2", ClaimBatch: ClaimBatch{Batch: []claims.Claim{{Ip: "1.1.1.2", Name: "b", TimeMs: 2}}}},
	}
	acks, fails, _ := planAcksAfterApply(context.Background(), applier, poison, msgs, nil, 0, nil)
	if len(acks) != 2 {
		t.Fatalf("acks=%d want 2", len(acks))
	}
	if fails != 0 {
		t.Fatalf("applyFailures=%d want 0", fails)
	}
	if leaseIDOf(acks[0]) != "L1" || leaseIDOf(acks[1]) != "L2" {
		t.Fatalf("unexpected leases: %q %q", leaseIDOf(acks[0]), leaseIDOf(acks[1]))
	}
	if applier.calls != 2 {
		t.Fatalf("ApplyBatch calls=%d want 2 (one per message)", applier.calls)
	}
}

func TestPlanAcksAfterApply_FailedMessageNoAck(t *testing.T) {
	poison := filepath.Join(t.TempDir(), "poison.ndjson")
	applier := &failByIndexApplier{failAt: map[int]bool{0: true}}
	msgs := []ClaimBatchMessage{
		{LeaseID: "bad", ClaimBatch: ClaimBatch{Batch: []claims.Claim{{Ip: "1.1.1.1", Name: "a", TimeMs: 1}}}},
	}
	acks, fails, _ := planAcksAfterApply(context.Background(), applier, poison, msgs, nil, 0, nil)
	if len(acks) != 0 {
		t.Fatalf("expected no acks, got %#v", acks)
	}
	if fails != 1 {
		t.Fatalf("applyFailures=%d want 1", fails)
	}
}

func TestPlanAcksAfterApply_MixedSiblingsIndependent(t *testing.T) {
	poison := filepath.Join(t.TempDir(), "poison.ndjson")
	applier := &failByIndexApplier{failAt: map[int]bool{1: true}}
	msgs := []ClaimBatchMessage{
		{LeaseID: "ok1", ClaimBatch: ClaimBatch{Batch: []claims.Claim{{Ip: "1.1.1.1", Name: "a", TimeMs: 1}}}},
		{LeaseID: "fail", ClaimBatch: ClaimBatch{Batch: []claims.Claim{{Ip: "1.1.1.2", Name: "b", TimeMs: 2}}}},
		{LeaseID: "ok2", ClaimBatch: ClaimBatch{Batch: []claims.Claim{{Ip: "1.1.1.3", Name: "c", TimeMs: 3}}}},
	}
	parseErrs := []ClaimBatchError{{LeaseID: "poison", RawBody: "nope", Err: errors.New("parse")}}
	acks, fails, _ := planAcksAfterApply(context.Background(), applier, poison, msgs, parseErrs, 0, nil)
	got := map[string]bool{}
	for _, a := range acks {
		got[leaseIDOf(a)] = true
	}
	if !got["poison"] || !got["ok1"] || !got["ok2"] {
		t.Fatalf("missing expected acks: %#v", got)
	}
	if got["fail"] {
		t.Fatalf("failed lease was acked: %#v", got)
	}
	if fails != 1 {
		t.Fatalf("applyFailures=%d want 1", fails)
	}
	if applier.calls != 3 {
		t.Fatalf("ApplyBatch calls=%d want 3", applier.calls)
	}
}

func TestConsumePull_AllApplyFailuresBackoffGrows(t *testing.T) {
	poison := filepath.Join(t.TempDir(), "poison.ndjson")
	applier := &failByIndexApplier{failAt: map[int]bool{0: true, 1: true}}
	msgs := []ClaimBatchMessage{
		{LeaseID: "f1", ClaimBatch: ClaimBatch{Batch: []claims.Claim{{Ip: "1.1.1.1", Name: "a", TimeMs: 1}}}},
		{LeaseID: "f2", ClaimBatch: ClaimBatch{Batch: []claims.Claim{{Ip: "1.1.1.2", Name: "b", TimeMs: 2}}}},
	}
	b := newLoopBackoff()
	var sleepCalls int
	b.sleepFn = func(d time.Duration) {
		sleepCalls++
		if d < time.Millisecond {
			t.Fatalf("sleep duration too small: %v", d)
		}
	}
	noopAck := func(acks []queues.MessageAckParamsAck) error {
		if len(acks) != 0 {
			t.Fatalf("unexpected acks on total failure: %#v", acks)
		}
		return nil
	}

	consumePull(context.Background(), applier, poison, msgs, nil, b, 0, noopAck)
	if sleepCalls != 1 {
		t.Fatalf("sleepCalls=%d want 1", sleepCalls)
	}
	if b.delay != 2*time.Second {
		t.Fatalf("delay after first failure=%v want 2s", b.delay)
	}

	applier.idx = 0
	consumePull(context.Background(), applier, poison, msgs, nil, b, 0, noopAck)
	if sleepCalls != 2 {
		t.Fatalf("sleepCalls=%d want 2", sleepCalls)
	}
	if b.delay != 4*time.Second {
		t.Fatalf("delay after second failure=%v want 4s", b.delay)
	}
}

func TestConsumePull_SuccessPathResetsBackoff(t *testing.T) {
	poison := filepath.Join(t.TempDir(), "poison.ndjson")
	applier := &failByIndexApplier{failAt: map[int]bool{}}
	msgs := []ClaimBatchMessage{
		{LeaseID: "ok", ClaimBatch: ClaimBatch{Batch: []claims.Claim{{Ip: "1.1.1.1", Name: "a", TimeMs: 1}}}},
	}
	b := newLoopBackoff()
	b.delay = 16 * time.Second
	b.sleepFn = func(d time.Duration) {
		t.Fatalf("success path must not sleep (got %v)", d)
	}
	var acked int
	consumePull(context.Background(), applier, poison, msgs, nil, b, 0, func(acks []queues.MessageAckParamsAck) error {
		acked = len(acks)
		return nil
	})
	if acked != 1 {
		t.Fatalf("acked=%d want 1", acked)
	}
	if b.delay != time.Second {
		t.Fatalf("delay after success=%v want 1s", b.delay)
	}
}

func leaseIDOf(a queues.MessageAckParamsAck) string {
	return a.LeaseID.Value
}
