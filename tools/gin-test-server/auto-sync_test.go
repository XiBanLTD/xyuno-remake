package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
	"time"
)

type syncReceiver struct {
	mu                                             sync.Mutex
	settingsStatus, entityStatus, checkpointStatus int
	minutes, batchItems                            int
	entities                                       []Batch
	checkpoints                                    [][]checkpoint
	malformed                                      bool
	rejectFirstStats                               bool
	requests                                       int
}

func (r *syncReceiver) serve(w http.ResponseWriter, req *http.Request) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.requests++
	switch req.URL.Path {
	case "/internal/v1/ingest/settings":
		if r.settingsStatus != 0 {
			w.WriteHeader(r.settingsStatus)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"code": "ok", "data": syncSettings{Revision: 1, Minutes: r.minutes, BatchItems: r.batchItems}})
	case "/internal/v1/ingest/entities":
		var batch Batch
		if err := json.NewDecoder(req.Body).Decode(&batch); err != nil {
			w.WriteHeader(400)
			return
		}
		r.entities = append(r.entities, batch)
		if r.entityStatus != 0 {
			w.WriteHeader(r.entityStatus)
			return
		}
		if r.malformed {
			fmt.Fprint(w, `{"code":"ok","data":{"results":[]}}`)
			return
		}
		results := []map[string]any{}
		stats := 0
		for i, item := range batch.Items {
			value := "accepted"
			if item.Type == "account.stats" {
				if stats == 0 && r.rejectFirstStats {
					value = "rejected"
				}
				stats++
			}
			results = append(results, map[string]any{"index": i, "result": value})
		}
		json.NewEncoder(w).Encode(map[string]any{"code": "ok", "data": map[string]any{"results": results}})
	case "/internal/v1/ingest/checkpoints":
		var body struct {
			Items []checkpoint `json:"items"`
		}
		if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
			w.WriteHeader(400)
			return
		}
		r.checkpoints = append(r.checkpoints, body.Items)
		if r.checkpointStatus != 0 {
			w.WriteHeader(r.checkpointStatus)
			return
		}
		results := []map[string]any{}
		for i := range body.Items {
			results = append(results, map[string]any{"index": i, "result": "accepted"})
		}
		json.NewEncoder(w).Encode(map[string]any{"code": "ok", "data": map[string]any{"results": results}})
	default:
		w.WriteHeader(404)
	}
}
func autoFixture(t *testing.T, r *syncReceiver, count int) (*App, *autoSync, Config) {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(r.serve))
	t.Cleanup(server.Close)
	c := testConfig(t)
	c.Business = BusinessConfig{Origin: server.URL, TokenFile: c.TokenFile, Transport: Transport{Mode: "plain"}}
	c.AutoSync = &AutoSyncConfig{StateFile: filepath.Join(t.TempDir(), "sync.json"), Count: count}
	a, _, err := newApp(c)
	if err != nil {
		t.Fatal(err)
	}
	worker, err := openAutoSync(a)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(worker.close)
	return a, worker, c
}
func tick(t *testing.T, s *autoSync, now time.Time) {
	t.Helper()
	if err := s.tick(context.Background(), now); err != nil {
		t.Fatal(err)
	}
}
func lastCheckpoints(r *syncReceiver) map[string]checkpoint {
	by := map[string]checkpoint{}
	for _, item := range r.checkpoints[len(r.checkpoints)-1] {
		by[item.Stream] = item
	}
	return by
}
func TestAutoSyncSettingsScheduleAndStableAccounts(t *testing.T) {
	r := &syncReceiver{minutes: 15, batchItems: 500, settingsStatus: 403}
	a, s, _ := autoFixture(t, r, 2)
	now := time.Now().UTC()
	tick(t, s, now)
	if len(r.entities) != 0 || len(r.checkpoints) != 0 {
		t.Fatal("no configuration must not fabricate delivery or healthy status")
	}
	r.settingsStatus = 0
	tick(t, s, now.Add(time.Minute))
	if len(r.entities) != 1 || len(a.accounts) != 2 {
		t.Fatal("first valid configuration must synchronize immediately")
	}
	initial := r.entities[0]
	tick(t, s, now.Add(15*time.Minute))
	if len(r.entities) != 1 {
		t.Fatal("interval begins after the first confirmed synchronization")
	}
	// An operator's new interval takes effect at the next settings poll.
	r.minutes = 1
	tick(t, s, now.Add(16*time.Minute))
	if len(r.entities) != 2 {
		t.Fatal("new interval not consumed")
	}
	for i, item := range r.entities[1].Items {
		if item.ID != initial.Items[i].ID || item.Revision != "2" {
			t.Fatal("periodic synchronization must reuse IDs with a new revision")
		}
		if item.Type == "account.summary" && item.Data["created_at"] != initial.Items[i].Data["created_at"] {
			t.Fatal("registration time changed")
		}
	}
	cp := lastCheckpoints(r)
	for _, name := range []string{"account.summary", "account.stats"} {
		if cp[name].Acked != 4 || cp[name].Pending != 0 || cp[name].AckedAt == nil {
			t.Fatalf("wrong checkpoint: %+v", cp[name])
		}
	}
}
func TestAutoSyncUnknownReceiptSurvivesRestartWithoutNewAccounts(t *testing.T) {
	r := &syncReceiver{minutes: 15, batchItems: 500, malformed: true}
	_, s, c := autoFixture(t, r, 1)
	now := time.Now().UTC()
	tick(t, s, now)
	original := r.entities[0]
	for _, cp := range lastCheckpoints(r) {
		if cp.Acked != 0 || cp.Pending != 1 || cp.Blocked != 0 || cp.Oldest == nil {
			t.Fatalf("unknown was acknowledged: %+v", cp)
		}
	}
	s.close()
	a, _, err := newApp(c)
	if err != nil {
		t.Fatal(err)
	}
	restored, err := openAutoSync(a)
	if err != nil {
		t.Fatal(err)
	}
	defer restored.close()
	if len(a.accounts) != 1 {
		t.Fatal("restart did not restore reverse-readable accounts")
	}
	r.malformed = false
	tick(t, restored, now.Add(time.Minute))
	if !reflect.DeepEqual(original, r.entities[1]) {
		t.Fatal("unknown delivery must replay the identical frozen payload")
	}
	if len(restored.state.Records) != 0 {
		t.Fatal("confirmed records remained pending")
	}
	for _, cp := range lastCheckpoints(r) {
		if cp.Acked != 1 || cp.Pending != 0 {
			t.Fatalf("wrong recovered checkpoint: %+v", cp)
		}
	}
	tick(t, restored, now.Add(2*time.Minute))
	if len(r.entities) != 2 {
		t.Fatal("restart must not trigger an extra batch")
	}
}
func TestAutoSyncAuthorizationRestoresAndCheckpointFailureDoesNotResendEntities(t *testing.T) {
	r := &syncReceiver{minutes: 15, batchItems: 500, entityStatus: 403}
	_, s, _ := autoFixture(t, r, 1)
	now := time.Now().UTC()
	tick(t, s, now)
	for _, cp := range lastCheckpoints(r) {
		if cp.Acked != 0 || cp.Pending != 1 || cp.Blocked != 1 {
			t.Fatalf("403 not reported as blocked: %+v", cp)
		}
	}
	r.entityStatus = 0
	r.settingsStatus = 403
	r.checkpointStatus = 403
	tick(t, s, now.Add(time.Minute))
	if !reflect.DeepEqual(r.entities[0], r.entities[1]) {
		t.Fatal("authorization recovery changed original payload")
	}
	r.settingsStatus = 0
	r.checkpointStatus = 0
	tick(t, s, now.Add(2*time.Minute))
	if len(r.entities) != 2 {
		t.Fatal("checkpoint failure caused confirmed entities to be resent")
	}
	for _, cp := range lastCheckpoints(r) {
		if cp.Pending != 0 || cp.Blocked != 0 || cp.Acked != 1 {
			t.Fatalf("authorization did not recover: %+v", cp)
		}
	}
}
func TestAutoSyncRejectedItemHoldsContiguousWatermark(t *testing.T) {
	r := &syncReceiver{minutes: 1, batchItems: 500, rejectFirstStats: true}
	_, s, _ := autoFixture(t, r, 2)
	now := time.Now().UTC()
	tick(t, s, now)
	cp := lastCheckpoints(r)
	if cp["account.summary"].Acked != 2 || cp["account.stats"].Acked != 0 || cp["account.stats"].Pending != 1 || cp["account.stats"].Blocked != 1 {
		t.Fatalf("skipped rejected sequence: %+v", cp)
	}
	tick(t, s, now.Add(20*time.Minute))
	if len(r.entities) != 1 {
		t.Fatal("a semantic rejection must not generate replacement accounts or retry invalid payloads")
	}
}
func TestAutoSyncRespectsBatchLimitAndPersistsBeforeSend(t *testing.T) {
	r := &syncReceiver{minutes: 15, batchItems: 1}
	_, s, _ := autoFixture(t, r, 2)
	tick(t, s, time.Now().UTC())
	if len(r.entities) != 4 {
		t.Fatal("settings batch limit ignored")
	}
	for _, batch := range r.entities {
		if len(batch.Items) != 1 {
			t.Fatal("batch too large")
		}
	}
	// A failed durable write must stop before creating any new external side effect.
	if err := os.Remove(s.config.StateFile); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(s.config.StateFile, 0700); err != nil {
		t.Fatal(err)
	}
	if err := s.tick(context.Background(), time.Now().Add(time.Hour)); err == nil {
		t.Fatal("persistence failure swallowed")
	}
	if len(r.entities) != 4 {
		t.Fatal("sent after durable state write failed")
	}
}
func TestAutoSyncStateOwnershipAndExclusiveLock(t *testing.T) {
	r := &syncReceiver{minutes: 15, batchItems: 500}
	a, s, c := autoFixture(t, r, 1)
	if _, err := openAutoSync(a); err == nil {
		t.Fatal("two owners opened the same state")
	}
	s.close()
	c.Listen = "127.0.0.1:1"
	other, _, err := newApp(c)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := openAutoSync(other); err == nil {
		t.Fatal("state from a different target was accepted")
	}
}
func TestAutoSyncOptInLeavesV0Untouched(t *testing.T) {
	r := &syncReceiver{minutes: 15, batchItems: 500}
	a, _, c := autoFixture(t, r, 1)
	// The default application has configuration, but no auto_sync opt-in.
	c.AutoSync = nil
	c.Targets = map[string]TargetConfig{}
	a, _, err := newApp(c)
	if err != nil {
		t.Fatal(err)
	}
	stop, err := a.startAutoSync(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	stop()
	if r.requests != 0 {
		t.Fatal("manual-only target received an automatic request")
	}
}

func TestAutoSyncMultiTargetSelectsOnlyV1(t *testing.T) {
	c := testConfig(t)
	c.Targets = map[string]TargetConfig{}
	receivers := map[string]*syncReceiver{}
	for _, name := range []string{"v0", "v1"} {
		receiver := &syncReceiver{minutes: 15, batchItems: 500}
		receivers[name] = receiver
		upstream := httptest.NewServer(http.HandlerFunc(receiver.serve))
		t.Cleanup(upstream.Close)
		dir := t.TempDir()
		readToken := filepath.Join(dir, "read.token")
		outToken := filepath.Join(dir, "out.token")
		if err := os.WriteFile(readToken, []byte("read-"+name+"-01234567890123456789012345678901"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(outToken, []byte("out-"+name+"-01234567890123456789012345678901"), 0600); err != nil {
			t.Fatal(err)
		}
		target := TargetConfig{TokenFile: readToken, ReadbackListen: map[string]string{"v0": "127.0.0.1:18401", "v1": "127.0.0.1:18291"}[name], Business: BusinessConfig{Origin: upstream.URL, TokenFile: outToken, Transport: Transport{Mode: "plain"}}}
		if name == "v1" {
			target.AutoSync = &AutoSyncConfig{StateFile: filepath.Join(dir, "sync.json"), Count: 1}
		}
		c.Targets[name] = target
	}
	a, _, err := newApp(c)
	if err != nil {
		t.Fatal(err)
	}
	if a.targets["v0"].config.AutoSync != nil || a.targets["v1"].config.AutoSync == nil {
		t.Fatal("target opt-in did not survive configuration")
	}
	s, err := openAutoSync(a.targets["v1"])
	if err != nil {
		t.Fatal(err)
	}
	defer s.close()
	tick(t, s, time.Now().UTC())
	if receivers["v0"].requests != 0 || len(receivers["v1"].entities) != 1 || len(a.targets["v1"].accounts) != 1 || len(a.targets["v0"].accounts) != 0 || len(a.accounts) != 0 {
		t.Fatal("automatic synchronization crossed target boundaries")
	}
}

func TestAutoSyncConfigurationBoundaries(t *testing.T) {
	for _, config := range []AutoSyncConfig{{StateFile: "relative.json", Count: 1}, {StateFile: "/state/../sync.json", Count: 1}, {StateFile: "/state/sync.json", Count: 0}, {StateFile: "/state/sync.json", Count: 251}} {
		if validateAutoSync(&config, true) == nil {
			t.Fatalf("accepted invalid configuration: %+v", config)
		}
	}
	if validateAutoSync(&AutoSyncConfig{StateFile: "/state/sync.json", Count: 1}, false) == nil {
		t.Fatal("automatic synchronization without Business was accepted")
	}
}
