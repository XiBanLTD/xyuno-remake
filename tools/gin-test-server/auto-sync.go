package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Presence opts in one fixed destination. Other targets retain manual-only behavior.
type AutoSyncConfig struct {
	StateFile string `json:"state_file"`
	Count     int    `json:"count"`
}
type syncSettings struct {
	Revision   int64 `json:"revision"`
	Minutes    int   `json:"stats_interval_minutes"`
	BatchItems int   `json:"batch_items"`
}
type syncRecord struct {
	Entity     Entity `json:"entity"`
	Seq        uint64 `json:"seq"`
	OccurredAt string `json:"occurred_at"`
	State      string `json:"state"` // pending, blocked, acked
	Retryable  bool   `json:"retryable,omitempty"`
	Error      string `json:"error,omitempty"`
	Reason     string `json:"reason,omitempty"`
	Field      string `json:"field,omitempty"`
}
type syncStream struct {
	Next    uint64  `json:"next"`
	Acked   uint64  `json:"acked"`
	AckedAt *string `json:"acked_at"`
}
type syncState struct {
	Version      int                    `json:"version"`
	Owner        string                 `json:"owner"`
	Settings     *syncSettings          `json:"settings"`
	Accounts     Batch                  `json:"accounts"`
	Records      []syncRecord           `json:"records"`
	Streams      map[string]*syncStream `json:"streams"`
	LastSyncedAt string                 `json:"last_synced_at"`
}
type autoSync struct {
	app    *App
	config AutoSyncConfig
	state  syncState
	lock   *os.File
}
type checkpoint struct {
	Stream  string  `json:"stream"`
	Acked   uint64  `json:"acked_through_seq,string"`
	AckedAt *string `json:"acked_through_occurred_at"`
	Pending int     `json:"pending"`
	Blocked int     `json:"blocked"`
	Oldest  *string `json:"oldest_pending_at"`
}

func targetApps(a *App) []*App {
	apps := make([]*App, 0, len(a.targets))
	for _, target := range a.targets {
		apps = append(apps, target)
	}
	return apps
}
func validateAutoSync(c *AutoSyncConfig, hasBusiness bool) error {
	if c == nil {
		return nil
	}
	if !hasBusiness || !filepath.IsAbs(c.StateFile) || filepath.Clean(c.StateFile) != c.StateFile || c.Count < 1 || c.Count > 250 {
		return errors.New("auto_sync requires configured Business, an absolute clean state_file, and count 1–250")
	}
	return nil
}
func openAutoSync(a *App) (*autoSync, error) {
	c := *a.config.AutoSync
	if err := os.MkdirAll(filepath.Dir(c.StateFile), 0700); err != nil {
		return nil, err
	}
	lock, err := os.OpenFile(c.StateFile+".lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lock.Close()
		return nil, fmt.Errorf("auto_sync state already in use: %w", err)
	}
	s := &autoSync{app: a, config: c, lock: lock}
	owner := strings.TrimRight(a.config.Business.Origin, "/") + "|" + a.config.Listen
	s.state = syncState{Version: 1, Owner: owner, Streams: map[string]*syncStream{"account.summary": {}, "account.stats": {}}}
	raw, err := os.ReadFile(c.StateFile)
	if err == nil {
		if err = json.Unmarshal(raw, &s.state); err == nil {
			err = s.validate(owner)
		}
	} else if os.IsNotExist(err) {
		err = s.save()
	}
	if err != nil {
		s.close()
		return nil, fmt.Errorf("auto_sync state: %w", err)
	}
	if len(s.state.Accounts.Items) > 0 {
		a.remember(s.state.Accounts)
	}
	return s, nil
}
func (s *autoSync) close() { _ = syscall.Flock(int(s.lock.Fd()), syscall.LOCK_UN); _ = s.lock.Close() }
func validSettings(v *syncSettings) bool {
	return v != nil && v.Revision >= 0 && v.Minutes >= 1 && v.Minutes <= 1440 && v.BatchItems >= 1 && v.BatchItems <= 500
}
func (s *autoSync) validate(owner string) error {
	if s.state.Version != 1 || s.state.Owner != owner || len(s.state.Streams) != 2 || (s.state.Settings != nil && !validSettings(s.state.Settings)) {
		return errors.New("state version, target or settings differ; retain the original file for reconciliation")
	}
	for _, name := range []string{"account.summary", "account.stats"} {
		stream := s.state.Streams[name]
		if stream == nil || stream.Acked > stream.Next {
			return errors.New("invalid stream cursor")
		}
	}
	if len(s.state.Accounts.Items) > 0 && len(s.state.Accounts.Items) != 2*s.config.Count {
		return errors.New("auto_sync count differs from persisted accounts")
	}
	for i, item := range s.state.Accounts.Items {
		kind := "account.summary"
		if i%2 == 1 {
			kind = "account.stats"
		}
		if item.Type != kind || item.Data == nil || item.ID == "" || (i%2 == 1 && item.ID != s.state.Accounts.Items[i-1].ID) {
			return errors.New("invalid persisted accounts")
		}
	}
	seen := make(map[string]map[uint64]bool)
	for _, name := range []string{"account.summary", "account.stats"} {
		seen[name] = make(map[uint64]bool)
	}
	for _, r := range s.state.Records {
		stream := s.state.Streams[r.Entity.Type]
		if stream == nil || r.Seq == 0 || r.Seq > stream.Next || seen[r.Entity.Type][r.Seq] || (r.State != "pending" && r.State != "blocked" && r.State != "acked") {
			return errors.New("invalid pending delivery")
		}
		seen[r.Entity.Type][r.Seq] = true
	}
	for name, stream := range s.state.Streams {
		if stream.Next-stream.Acked > uint64(len(s.state.Records)) {
			return errors.New("missing pending delivery")
		}
		for seq := stream.Acked + 1; seq <= stream.Next; seq++ {
			if !seen[name][seq] {
				return errors.New("missing pending delivery")
			}
		}
	}
	if len(s.state.Records) == 0 && len(s.state.Accounts.Items) > 0 {
		if _, err := time.Parse(time.RFC3339Nano, s.state.LastSyncedAt); err != nil {
			return errors.New("invalid last synchronization time")
		}
	}

	return nil
}
func (s *autoSync) save() error {
	raw, err := json.MarshalIndent(s.state, "", "  ")
	if err != nil {
		return err
	}
	// The queue is durable before sending. Rename and directory fsync preserve that order after a crash.
	file, err := os.CreateTemp(filepath.Dir(s.config.StateFile), ".gin-sync-*")
	if err != nil {
		return err
	}
	name := file.Name()
	defer os.Remove(name)
	if _, err = file.Write(raw); err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err = os.Rename(name, s.config.StateFile); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(s.config.StateFile))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}
func (a *App) startAutoSync(parent context.Context) (func(), error) {
	workers := []*autoSync{}
	for _, target := range append([]*App{a}, targetApps(a)...) {
		if target.config.AutoSync == nil {
			continue
		}
		worker, err := openAutoSync(target)
		if err != nil {
			for _, w := range workers {
				w.close()
			}
			return nil, err
		}
		workers = append(workers, worker)
	}
	ctx, cancel := context.WithCancel(parent)
	var wg sync.WaitGroup
	for _, worker := range workers {
		wg.Add(1)
		go func(s *autoSync) {
			defer wg.Done()
			defer s.close()
			ticker := time.NewTicker(time.Minute)
			defer ticker.Stop()
			for {
				if err := s.tick(ctx, time.Now().UTC()); err != nil {
					s.app.syncFailed.Store(true)
					log.Printf("Gin auto_sync stopped: %v", err)
					return
				}
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
				}
			}
		}(worker)
	}
	return func() { cancel(); wg.Wait() }, nil
}

// All requests use the existing per-target application Bearer and transport. Peer identity is never forged.
func (s *autoSync) request(ctx context.Context, method, path string, body any) (int, []byte, error) {
	var input io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		input = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(s.app.config.Business.Origin, "/")+path, input)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Authorization", "Bearer "+s.app.businessToken)
	req.Header.Set("Content-Type", "application/json")
	res, err := s.app.client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, (1<<20)+1))
	if err != nil || len(raw) > 1<<20 {
		return res.StatusCode, nil, errors.New("incomplete response")
	}
	return res.StatusCode, raw, nil
}
func (s *autoSync) settings(ctx context.Context) {
	status, raw, err := s.request(ctx, http.MethodGet, "/internal/v1/ingest/settings", nil)
	var reply struct {
		Code string       `json:"code"`
		Data syncSettings `json:"data"`
	}
	if err != nil || status != 200 || json.Unmarshal(raw, &reply) != nil || reply.Code != "ok" || !validSettings(&reply.Data) {
		log.Printf("Gin auto_sync settings unavailable (HTTP %d); retaining last valid configuration", status)
		return
	}
	if s.state.Settings != nil && reply.Data.Revision < s.state.Settings.Revision {
		log.Printf("Gin auto_sync ignored stale settings revision")
		return
	}
	s.state.Settings = &reply.Data
}
func (s *autoSync) enqueue(now time.Time) error {
	batch, err := fakeBatch(s.config.Count)
	if err != nil {
		return err
	}
	if len(s.state.Accounts.Items) > 0 {
		for i := range batch.Items {
			previous := s.state.Accounts.Items[i]
			revision, err := strconv.ParseUint(previous.Revision, 10, 64)
			if err != nil {
				return err
			}
			batch.Items[i].ID = previous.ID
			batch.Items[i].Revision = strconv.FormatUint(revision+1, 10)
			if previous.Type == "account.summary" {
				batch.Items[i].Data = previous.Data
			} else {
				for _, key := range []string{"online_ms", "used_data_bytes"} {
					before, err := strconv.ParseUint(fmt.Sprint(previous.Data[key]), 10, 64)
					if err != nil {
						return err
					}
					delta, err := strconv.ParseUint(fmt.Sprint(batch.Items[i].Data[key]), 10, 64)
					if err != nil {
						return err
					}
					batch.Items[i].Data[key] = strconv.FormatUint(before+delta, 10)
				}
			}
		}
	}
	s.state.Accounts = batch
	for _, item := range batch.Items {
		stream := s.state.Streams[item.Type]
		stream.Next++
		s.state.Records = append(s.state.Records, syncRecord{Entity: item, Seq: stream.Next, OccurredAt: now.Format(time.RFC3339Nano), State: "pending"})
	}
	if err = s.save(); err != nil {
		return err
	}
	s.app.remember(batch)
	return nil
}

// Receipt indexes refer to exactly this frozen request; an invalid/partial receipt confirms nothing.
type itemResult struct {
	Index  *int   `json:"index"`
	Result string `json:"result"`
	Reason string `json:"reason,omitempty"`
	Field  string `json:"field,omitempty"`
}

func confirmedResults(raw []byte, count int) ([]itemResult, error) {
	var reply struct {
		Code string `json:"code"`
		Data struct {
			Results []itemResult `json:"results"`
		} `json:"data"`
	}
	if json.Unmarshal(raw, &reply) != nil || reply.Code != "ok" || len(reply.Data.Results) != count {
		return nil, errors.New("missing item confirmations")
	}
	seen := make(map[int]bool)
	for _, r := range reply.Data.Results {
		if r.Index == nil || *r.Index < 0 || *r.Index >= count || seen[*r.Index] {
			return nil, errors.New("invalid receipt index")
		}
		seen[*r.Index] = true
		switch r.Result {
		case "accepted", "duplicate", "rejected", "stale":
		default:
			return nil, errors.New("invalid receipt result")
		}
	}
	return reply.Data.Results, nil
}
func (s *autoSync) deliver(ctx context.Context, now time.Time) error {
	selected := []int{}
	for i, r := range s.state.Records {
		if r.State == "pending" || (r.State == "blocked" && r.Retryable) {
			selected = append(selected, i)
		}
	}
	for len(selected) > 0 {
		size := s.state.Settings.BatchItems
		if size > len(selected) {
			size = len(selected)
		}
		indexes := selected[:size]
		selected = selected[size:]
		batch := Batch{}
		for _, i := range indexes {
			batch.Items = append(batch.Items, s.state.Records[i].Entity)
		}
		status, raw, err := s.request(ctx, http.MethodPost, "/internal/v1/ingest/entities", batch)
		var results []itemResult
		if err == nil && status >= 200 && status < 300 {
			results, err = confirmedResults(raw, len(indexes))
		}
		if err != nil || status < 200 || status >= 300 {
			for _, i := range indexes {
				r := &s.state.Records[i]
				r.State = "pending"
				r.Retryable = true
				r.Error = "delivery_unknown"
				if status >= 400 && status < 500 {
					r.State = "blocked"
					r.Error = fmt.Sprintf("http_%d", status)
				}
			}
			log.Printf("Gin auto_sync entities unconfirmed (HTTP %d); retaining original batch", status)
			if err = s.save(); err != nil {
				return err
			}
			break
		}
		for _, result := range results {
			r := &s.state.Records[indexes[*result.Index]]
			switch result.Result {
			case "accepted", "duplicate":
				r.State = "acked"
				r.Retryable = false
				r.Error = ""
			default:
				r.State = "blocked"
				r.Retryable = false
				r.Error = result.Result
				r.Reason = result.Reason
				r.Field = result.Field
			}
		}
		// Advance only over the contiguous confirmed prefix, including confirmations from earlier requests.
		for _, r := range s.state.Records {
			stream := s.state.Streams[r.Entity.Type]
			if r.State == "acked" && r.Seq == stream.Acked+1 {
				stream.Acked = r.Seq
				t := r.OccurredAt
				stream.AckedAt = &t
			}
		}
		if err = s.save(); err != nil {
			return err
		}
	}
	if len(s.state.Records) > 0 {
		complete := true
		for _, r := range s.state.Records {
			if r.State != "acked" {
				complete = false
				break
			}
		}
		if complete {
			s.state.Records = nil
			s.state.LastSyncedAt = now.Format(time.RFC3339Nano)
			return s.save()
		}
	}
	return nil
}
func (s *autoSync) checkpoints() []checkpoint {
	items := []checkpoint{}
	for _, name := range []string{"account.summary", "account.stats"} {
		stream := s.state.Streams[name]
		if stream.Next == 0 {
			continue
		}
		item := checkpoint{Stream: name, Acked: stream.Acked, AckedAt: stream.AckedAt}
		for _, r := range s.state.Records {
			if r.Entity.Type == name && r.State != "acked" {
				item.Pending++
				if r.State == "blocked" {
					item.Blocked++
				}
				if item.Oldest == nil || r.OccurredAt < *item.Oldest {
					t := r.OccurredAt
					item.Oldest = &t
				}
			}
		}
		items = append(items, item)
	}
	return items
}
func (s *autoSync) tick(ctx context.Context, now time.Time) error {
	s.settings(ctx)
	if s.state.Settings == nil {
		return nil
	}
	if err := s.save(); err != nil {
		return err
	}
	if len(s.state.Records) == 0 {
		previous, err := time.Parse(time.RFC3339Nano, s.state.LastSyncedAt)
		if err != nil || !now.Before(previous.Add(time.Duration(s.state.Settings.Minutes)*time.Minute)) {
			if err := s.enqueue(now); err != nil {
				return err
			}
		}
	}
	if err := s.deliver(ctx, now); err != nil {
		return err
	}
	checkpoints := s.checkpoints()
	if len(checkpoints) == 0 {
		return nil
	}
	status, raw, err := s.request(ctx, http.MethodPost, "/internal/v1/ingest/checkpoints", struct {
		Items []checkpoint `json:"items"`
	}{checkpoints})
	if err == nil && status >= 200 && status < 300 {
		var results []itemResult
		results, err = confirmedResults(raw, len(checkpoints))
		for _, result := range results {
			if result.Result != "accepted" {
				err = errors.New("checkpoint rejected")
			}
		}
	}
	if err != nil || status < 200 || status >= 300 {
		log.Printf("Gin auto_sync checkpoint unconfirmed (HTTP %d); will report current state next minute", status)
	}
	return nil
}
