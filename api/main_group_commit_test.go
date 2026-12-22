package main

import (
	"context"
	"errors"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/cloudflare/cloudflare-go/v7/queues"
	"sean.lane.sh/api/claims"
)

type recordingApplier struct {
	batches   [][]claims.Claim
	failCalls map[int]bool // 0-based ApplyBatch call index
	calls     int
}

func (r *recordingApplier) ApplyBatch(ctx context.Context, batch []claims.Claim) error {
	_ = ctx
	cp := append([]claims.Claim(nil), batch...)
	r.batches = append(r.batches, cp)
	i := r.calls
	r.calls++
	if r.failCalls[i] {
		return errors.New("group boom")
	}
	return nil
}

func claim(ip, name string, tms float64) claims.Claim {
	return claims.Claim{Ip: ip, Name: name, TimeMs: tms}
}

func msg(lease string, claims ...claims.Claim) ClaimBatchMessage {
	return ClaimBatchMessage{LeaseID: lease, ClaimBatch: ClaimBatch{Batch: claims}}
}

func TestGroupCommit_DisabledUnsetOrZeroMatchesPerMessage(t *testing.T) {
	poison := filepath.Join(t.TempDir(), "poison.ndjson")
	msgs := []ClaimBatchMessage{
		msg("L1", claim("1.1.1.1", "a", 1), claim("1.1.1.2", "b", 2)),
		msg("L2", claim("1.1.1.3", "c", 3)),
	}
	for _, maxTx := range []int{0, -1} {
		t.Run("maxTx="+strconv.Itoa(maxTx), func(t *testing.T) {
			applier := &recordingApplier{}
			acks, fails, _ := planAcksAfterApply(context.Background(), applier, poison, msgs, nil, maxTx, nil)
			if fails != 0 || len(acks) != 2 {
				t.Fatalf("acks=%d fails=%d", len(acks), fails)
			}
			if applier.calls != 2 {
				t.Fatalf("calls=%d want 2", applier.calls)
			}
			if len(applier.batches[0]) != 2 || len(applier.batches[1]) != 1 {
				t.Fatalf("batch sizes %#v", sizes(applier.batches))
			}
			if leaseIDOf(acks[0]) != "L1" || leaseIDOf(acks[1]) != "L2" {
				t.Fatalf("leases %q %q", leaseIDOf(acks[0]), leaseIDOf(acks[1]))
			}
		})
	}
}

func TestGroupCommit_ExactBoundaryOneEngineCall(t *testing.T) {
	poison := filepath.Join(t.TempDir(), "poison.ndjson")
	// max=3; two messages with 2+1 claims → one group of 3
	msgs := []ClaimBatchMessage{
		msg("L1", claim("1.1.1.1", "a", 1), claim("1.1.1.2", "b", 2)),
		msg("L2", claim("1.1.1.3", "c", 3)),
	}
	applier := &recordingApplier{}
	acks, fails, _ := planAcksAfterApply(context.Background(), applier, poison, msgs, nil, 3, nil)
	if fails != 0 || len(acks) != 2 {
		t.Fatalf("acks=%d fails=%d", len(acks), fails)
	}
	if applier.calls != 1 {
		t.Fatalf("calls=%d want 1", applier.calls)
	}
	got := applier.batches[0]
	if len(got) != 3 || got[0].Name != "a" || got[1].Name != "b" || got[2].Name != "c" {
		t.Fatalf("order/size %#v", got)
	}
}

func TestGroupCommit_NextMessageRollover(t *testing.T) {
	poison := filepath.Join(t.TempDir(), "poison.ndjson")
	// max=3; 2+2 would exceed → [m0], [m1]
	msgs := []ClaimBatchMessage{
		msg("L1", claim("1.1.1.1", "a", 1), claim("1.1.1.2", "b", 2)),
		msg("L2", claim("1.1.1.3", "c", 3), claim("1.1.1.4", "d", 4)),
	}
	applier := &recordingApplier{}
	acks, fails, _ := planAcksAfterApply(context.Background(), applier, poison, msgs, nil, 3, nil)
	if fails != 0 || len(acks) != 2 {
		t.Fatalf("acks=%d fails=%d", len(acks), fails)
	}
	if applier.calls != 2 {
		t.Fatalf("calls=%d want 2 groups", applier.calls)
	}
	if len(applier.batches[0]) != 2 || len(applier.batches[1]) != 2 {
		t.Fatalf("sizes %#v", sizes(applier.batches))
	}
}

func TestGroupCommit_OversizedSingleMessageAlone(t *testing.T) {
	poison := filepath.Join(t.TempDir(), "poison.ndjson")
	msgs := []ClaimBatchMessage{
		msg("big", claim("1.1.1.1", "a", 1), claim("1.1.1.2", "b", 2), claim("1.1.1.3", "c", 3)),
		msg("small", claim("1.1.1.4", "d", 4)),
	}
	applier := &recordingApplier{}
	acks, fails, _ := planAcksAfterApply(context.Background(), applier, poison, msgs, nil, 2, nil)
	if fails != 0 || len(acks) != 2 {
		t.Fatalf("acks=%d fails=%d", len(acks), fails)
	}
	if applier.calls != 2 {
		t.Fatalf("calls=%d want 2", applier.calls)
	}
	if len(applier.batches[0]) != 3 || len(applier.batches[1]) != 1 {
		t.Fatalf("sizes %#v", sizes(applier.batches))
	}
}

func TestGroupCommit_GroupFailureFallbackMixedAcks(t *testing.T) {
	poison := filepath.Join(t.TempDir(), "poison.ndjson")
	msgs := []ClaimBatchMessage{
		msg("ok", claim("1.1.1.1", "a", 1)),
		msg("bad", claim("1.1.1.2", "b", 2)),
		msg("ok2", claim("1.1.1.3", "c", 3)),
	}
	// call0 = group (fail), call1=ok, call2=bad(fail), call3=ok2
	applier := &recordingApplier{failCalls: map[int]bool{0: true, 2: true}}
	acks, fails, _ := planAcksAfterApply(context.Background(), applier, poison, msgs, nil, 10, nil)
	got := map[string]bool{}
	for _, a := range acks {
		got[leaseIDOf(a)] = true
	}
	if !got["ok"] || !got["ok2"] || got["bad"] {
		t.Fatalf("acks %#v", got)
	}
	if fails != 1 {
		t.Fatalf("applyFailures=%d want 1", fails)
	}
	// 1 group attempt + 3 fallback
	if applier.calls != 4 {
		t.Fatalf("calls=%d want 4", applier.calls)
	}
	if len(applier.batches[0]) != 3 {
		t.Fatalf("group flatten size=%d", len(applier.batches[0]))
	}
}

func TestGroupCommit_ParsePoisonNeverEntersGroup(t *testing.T) {
	poison := filepath.Join(t.TempDir(), "poison.ndjson")
	msgs := []ClaimBatchMessage{
		msg("L1", claim("1.1.1.1", "a", 1)),
		msg("L2", claim("1.1.1.2", "b", 2)),
	}
	parseErrs := []ClaimBatchError{{LeaseID: "poison", RawBody: "nope", Err: errors.New("parse")}}
	applier := &recordingApplier{}
	acks, fails, _ := planAcksAfterApply(context.Background(), applier, poison, msgs, parseErrs, 100, nil)
	if fails != 0 {
		t.Fatal(fails)
	}
	got := map[string]bool{}
	for _, a := range acks {
		got[leaseIDOf(a)] = true
	}
	if !got["poison"] || !got["L1"] || !got["L2"] {
		t.Fatalf("acks %#v", got)
	}
	if applier.calls != 1 {
		t.Fatalf("calls=%d want 1 grouped apply (poison excluded)", applier.calls)
	}
	if len(applier.batches[0]) != 2 {
		t.Fatalf("group size=%d", len(applier.batches[0]))
	}
}

func TestGroupCommit_NoPrematureOrDoubleAck(t *testing.T) {
	poison := filepath.Join(t.TempDir(), "poison.ndjson")
	msgs := []ClaimBatchMessage{
		msg("L1", claim("1.1.1.1", "a", 1)),
		msg("L2", claim("1.1.1.2", "b", 2)),
	}
	applier := &recordingApplier{failCalls: map[int]bool{0: true, 1: true, 2: true}}
	acks, fails, _ := planAcksAfterApply(context.Background(), applier, poison, msgs, nil, 10, nil)
	if len(acks) != 0 {
		t.Fatalf("premature/double acks: %#v", acks)
	}
	if fails != 2 {
		t.Fatalf("fails=%d want 2", fails)
	}
}

func TestGroupCommit_A2Backoff_GroupFailThenFallbackSuccessResets(t *testing.T) {
	poison := filepath.Join(t.TempDir(), "poison.ndjson")
	msgs := []ClaimBatchMessage{
		msg("L1", claim("1.1.1.1", "a", 1)),
		msg("L2", claim("1.1.1.2", "b", 2)),
	}
	// group fails, both fallbacks succeed → applyFailures=0 → reset
	applier := &recordingApplier{failCalls: map[int]bool{0: true}}
	b := newLoopBackoff()
	b.delay = 16 * time.Second
	b.sleepFn = func(d time.Duration) {
		t.Fatalf("recovered fallback must reset, not sleep (%v)", d)
	}
	var acked int
	consumePull(context.Background(), applier, poison, msgs, nil, b, 10, func(acks []queues.MessageAckParamsAck) error {
		acked += len(acks)
		return nil
	})
	if acked != 2 {
		t.Fatalf("acked=%d", acked)
	}
	if b.delay != time.Second {
		t.Fatalf("delay=%v want reset 1s", b.delay)
	}
}

func TestGroupCommit_A2Backoff_RemainingFallbackFailuresGrow(t *testing.T) {
	poison := filepath.Join(t.TempDir(), "poison.ndjson")
	msgs := []ClaimBatchMessage{
		msg("L1", claim("1.1.1.1", "a", 1)),
		msg("L2", claim("1.1.1.2", "b", 2)),
	}
	// group fail, L1 ok, L2 fail → applyFailures=1 → sleep
	applier := &recordingApplier{failCalls: map[int]bool{0: true, 2: true}}
	b := newLoopBackoff()
	var sleeps int
	b.sleepFn = func(time.Duration) { sleeps++ }
	consumePull(context.Background(), applier, poison, msgs, nil, b, 10, func(acks []queues.MessageAckParamsAck) error {
		if len(acks) != 1 || leaseIDOf(acks[0]) != "L1" {
			t.Fatalf("acks %#v", acks)
		}
		return nil
	})
	if sleeps != 1 {
		t.Fatalf("sleeps=%d want 1", sleeps)
	}
	if b.delay != 2*time.Second {
		t.Fatalf("delay=%v want 2s", b.delay)
	}
}

func TestGroupClaimBatchMessages_Packing(t *testing.T) {
	msgs := []ClaimBatchMessage{
		msg("a", claim("1", "a", 1), claim("2", "b", 2)),
		msg("b", claim("3", "c", 3)),
		msg("c", claim("4", "d", 4), claim("5", "e", 5), claim("6", "f", 6)),
	}
	groups := groupClaimBatchMessages(msgs, 3)
	if len(groups) != 2 {
		t.Fatalf("groups=%d want 2", len(groups))
	}
	if len(groups[0]) != 2 || groups[0][0].LeaseID != "a" || groups[0][1].LeaseID != "b" {
		t.Fatalf("g0 %#v", groups[0])
	}
	if len(groups[1]) != 1 || groups[1][0].LeaseID != "c" {
		t.Fatalf("g1 %#v", groups[1])
	}
}

func sizes(batches [][]claims.Claim) []int {
	out := make([]int, len(batches))
	for i, b := range batches {
		out[i] = len(b)
	}
	return out
}
