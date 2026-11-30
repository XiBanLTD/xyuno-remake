package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"github.com/gin-gonic/gin"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type Transport struct {
	Mode       string `json:"mode"`
	Cert       string `json:"cert_file"`
	Key        string `json:"key_file"`
	CA         string `json:"ca_file"`
	ServerName string `json:"server_name"`
}
type BusinessConfig struct {
	Origin    string    `json:"origin"`
	TokenFile string    `json:"token_file"`
	Transport Transport `json:"transport"`
}
type TargetConfig struct {
	TokenFile      string          `json:"token_file"`
	ReadbackListen string          `json:"readback_listen"`
	Business       BusinessConfig  `json:"business"`
	AutoSync       *AutoSyncConfig `json:"auto_sync,omitempty"`
}
type Config struct {
	AllowRemote bool                    `json:"allow_remote"`
	Listen      string                  `json:"listen"`
	TokenFile   string                  `json:"token_file"`
	Transport   Transport               `json:"transport"`
	Business    BusinessConfig          `json:"business"`
	Targets     map[string]TargetConfig `json:"targets,omitempty"`
	AutoSync    *AutoSyncConfig         `json:"auto_sync,omitempty"`
}
type App struct {
	config               Config
	targets              map[string]*App
	token, businessToken string
	client               *http.Client
	mu                   sync.RWMutex
	accounts             map[string]map[string]any
	syncFailed           atomic.Bool
}
type FakeRequest struct {
	Count  int   `json:"count"`
	DryRun *bool `json:"dry_run"`
}
type Batch struct {
	Items []Entity `json:"items"`
}
type Entity struct {
	Type     string         `json:"type"`
	Schema   int            `json:"schema_version"`
	ID       string         `json:"entity_id"`
	Revision string         `json:"revision"`
	Data     map[string]any `json:"data"`
}

func tokenFile(path string) (string, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	value := strings.TrimSpace(string(raw))
	if len(value) < 32 || strings.ContainsAny(value, "\r\n\t ") {
		return "", errors.New("token file must contain a token of at least 32 bytes without whitespace")
	}
	return value, nil
}
func localHost(host string) bool { ip := net.ParseIP(host); return ip != nil && ip.IsLoopback() }
func tlsConfig(t Transport, server bool) (*tls.Config, error) {
	if t.Mode == "plain" {
		if t.Cert != "" || t.Key != "" || t.CA != "" || t.ServerName != "" {
			return nil, errors.New("plain mode must not contain TLS settings")
		}
		return nil, nil
	}
	if t.Mode != "tls" && t.Mode != "mtls" {
		return nil, errors.New("transport.mode must be plain, tls or mtls")
	}
	c := &tls.Config{MinVersion: tls.VersionTLS12, ServerName: t.ServerName}
	if server || t.Mode == "mtls" {
		cert, err := tls.LoadX509KeyPair(t.Cert, t.Key)
		if err != nil {
			return nil, err
		}
		c.Certificates = []tls.Certificate{cert}
	}
	if t.CA != "" {
		raw, err := os.ReadFile(t.CA)
		if err != nil {
			return nil, err
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(raw) {
			return nil, errors.New("CA file contains no certificates")
		}
		if server {
			c.ClientCAs = pool
		} else {
			c.RootCAs = pool
		}
	}
	if server && t.Mode == "mtls" {
		if c.ClientCAs == nil {
			return nil, errors.New("mtls listener needs ca_file")
		}
		c.ClientAuth = tls.RequireAndVerifyClientCert
	}
	return c, nil
}
func newApp(c Config) (*App, *tls.Config, error) {
	host, _, err := net.SplitHostPort(c.Listen)
	if err != nil || net.ParseIP(host) == nil || (!localHost(host) && (!c.AllowRemote || c.Transport.Mode == "plain")) {
		return nil, nil, errors.New("listen requires a numeric IP; remote test listeners require allow_remote and TLS")
	}
	token, err := tokenFile(c.TokenFile)
	if err != nil {
		return nil, nil, fmt.Errorf("server token: %w", err)
	}
	listener, err := tlsConfig(c.Transport, true)
	if err != nil {
		return nil, nil, fmt.Errorf("listener: %w", err)
	}
	a := &App{config: c, token: token, accounts: make(map[string]map[string]any)}
	if c.Business.Origin != "" {
		u, err := url.Parse(c.Business.Origin)
		if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") || (!localHost(u.Hostname()) && (!c.AllowRemote || c.Business.Transport.Mode == "plain")) {
			return nil, nil, errors.New("business.origin must have no path, query or credentials; remote test targets require allow_remote and TLS")
		}
		if (c.Business.Transport.Mode == "plain" && u.Scheme != "http") || (c.Business.Transport.Mode != "plain" && u.Scheme != "https") {
			return nil, nil, errors.New("business URL scheme must match transport mode")
		}
		outbound, err := tlsConfig(c.Business.Transport, false)
		if err != nil {
			return nil, nil, fmt.Errorf("business transport: %w", err)
		}
		a.businessToken, err = tokenFile(c.Business.TokenFile)
		if err != nil {
			return nil, nil, fmt.Errorf("business token: %w", err)
		}
		a.client = &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{TLSClientConfig: outbound, Proxy: nil}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	if err := validateAutoSync(c.AutoSync, a.client != nil); err != nil {
		return nil, nil, err
	}
	a.targets = make(map[string]*App)
	for name, target := range c.Targets {
		if name != "v0" && name != "v1" {
			return nil, nil, errors.New("target must be v0 or v1")
		}
		host, _, err := net.SplitHostPort(target.ReadbackListen)
		if err != nil || !localHost(host) {
			return nil, nil, errors.New("target readback_listen requires a numeric loopback address")
		}
		if target.ReadbackListen == c.Listen {
			return nil, nil, errors.New("target readback listener must be separate")
		}
		for _, existing := range a.targets {
			if existing.config.Listen == target.ReadbackListen {
				return nil, nil, errors.New("target readback listeners must be distinct")
			}
		}
		child, _, err := newApp(Config{AllowRemote: c.AllowRemote, Listen: target.ReadbackListen, TokenFile: target.TokenFile, Transport: Transport{Mode: "plain"}, Business: target.Business, AutoSync: target.AutoSync})
		if err != nil {
			return nil, nil, fmt.Errorf("target %s: %w", name, err)
		}
		if child.businessToken == child.token || child.businessToken == a.token {
			return nil, nil, errors.New("target outbound bearer must differ from readback and management bearers")
		}
		if child.token == a.token {
			return nil, nil, errors.New("target bearer must differ from default bearer")
		}
		for _, existing := range a.targets {
			if existing.token == child.token {
				return nil, nil, errors.New("target bearers must be distinct")
			}
		}
		a.targets[name] = child
	}
	paths := make(map[string]bool)
	for _, candidate := range append([]*App{a}, targetApps(a)...) {
		if candidate.config.AutoSync != nil {
			p := candidate.config.AutoSync.StateFile
			if paths[p] {
				return nil, nil, errors.New("auto_sync state files must be distinct")
			}
			paths[p] = true
		}
	}
	return a, listener, nil
}
func randomHex() (string, error) {
	var b [16]byte
	_, err := rand.Read(b[:])
	return hex.EncodeToString(b[:]), err
}
func randomN(max int64) (int64, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(max))
	if err != nil {
		return 0, err
	}
	return n.Int64(), nil
}
func fakeBatch(count int) (Batch, error) {
	b := Batch{Items: make([]Entity, 0, count*2)}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	for i := 0; i < count; i++ {
		suffix, err := randomHex()
		if err != nil {
			return b, err
		}
		online, err := randomN(86400000)
		if err != nil {
			return b, err
		}
		used, err := randomN(1000000000)
		if err != nil {
			return b, err
		}
		id := "demo-gin-" + suffix
		b.Items = append(b.Items, Entity{Type: "account.summary", Schema: 1, ID: id, Revision: "1", Data: map[string]any{"tenant_id": "demo-gin", "status": "active", "created_at": now, "display_name": fmt.Sprintf("[Gin 假数据] 用户 %d", i+1), "registration_source": "admin", "email": suffix + "@example.invalid", "is_beta": i%2 == 0, "account_revision": 1}}, Entity{Type: "account.stats", Schema: 1, ID: id, Revision: "1", Data: map[string]any{"online_ms": fmt.Sprint(online), "last_active_at": now, "used_data_bytes": fmt.Sprint(used)}})
	}
	return b, nil
}
func failure(c *gin.Context, status int, code, message string) {
	c.AbortWithStatusJSON(status, gin.H{"code": code, "data": nil, "message": message})
}
func (a *App) router() *gin.Engine {
	r := gin.New()
	r.Use(gin.Recovery())
	r.GET("/healthz", func(c *gin.Context) {
		if a.syncFailed.Load() {
			c.JSON(503, gin.H{"status": "auto_sync_stopped", "service": "gin-test-client"})
			return
		}
		for _, target := range a.targets {
			if target.syncFailed.Load() {
				c.JSON(503, gin.H{"status": "auto_sync_stopped", "service": "gin-test-client"})
				return
			}
		}
		c.JSON(200, gin.H{"status": "ok", "service": "gin-test-client", "transport": a.config.Transport.Mode, "business_transport": a.config.Business.Transport.Mode})
	})
	r.Use(func(c *gin.Context) {
		token := a.token
		if subtle.ConstantTimeCompare([]byte(c.GetHeader("Authorization")), []byte("Bearer "+token)) != 1 {
			failure(c, 401, "unauthorized", "测试服务身份无效。")
			return
		}
		c.Header("Cache-Control", "no-store")
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20)
		c.Next()
	})
	r.POST("/internal/v1/communication-check", func(c *gin.Context) {
		c.JSON(200, gin.H{"code": "ok", "data": gin.H{"service": "client", "protocol": "mtls-proxy-v1"}, "message": "成功"})
	})
	r.POST("/test/echo", func(c *gin.Context) {
		var body any
		if err := c.ShouldBindJSON(&body); err != nil {
			failure(c, 400, "invalid_request", "需要有效 JSON。")
			return
		}
		c.JSON(200, gin.H{"code": "ok", "data": body, "message": "成功"})
	})
	r.POST("/test/fake-data", a.fake)
	r.POST("/test/push", a.fake)
	r.POST("/test/push/:target", func(c *gin.Context) {
		target := a.targets[c.Param("target")]
		if target == nil {
			failure(c, 404, "target_not_configured", "未配置此测试目标。")
			return
		}
		target.fake(c)
	})
	r.GET("/internal/v1/business-admin/product/accounts", a.readAccounts)
	r.GET("/internal/v1/business-admin/product/accounts/:id", a.readAccounts)
	return r
}

// Reverse delegation listeners expose only the existing read contract, never test writes.
func (a *App) readbackRouter() http.Handler {
	router := a.router()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || (r.URL.Path != "/internal/v1/business-admin/product/accounts" && !strings.HasPrefix(r.URL.Path, "/internal/v1/business-admin/product/accounts/")) {
			http.NotFound(w, r)
			return
		}
		router.ServeHTTP(w, r)
	})
}

// Only generated accounts are exposed. A delegated administrator is still required,
// matching the existing Client internal API; ordinary test callers use /test/*.
func (a *App) readAccounts(c *gin.Context) {
	raw, err := base64.RawURLEncoding.DecodeString(c.GetHeader("X-Review-Actor"))
	var actor struct {
		ID     string          `json:"id"`
		Role   string          `json:"role"`
		Tenant json.RawMessage `json:"tenant_id"`
	}
	if err != nil || json.Unmarshal(raw, &actor) != nil || actor.ID == "" || actor.Role != "superadmin" || !bytes.Equal(bytes.TrimSpace(actor.Tenant), []byte("null")) {
		failure(c, 403, "invalid_principal", "需要平台管理员委托身份。")
		return
	}
	a.mu.RLock()
	defer a.mu.RUnlock()
	if id := c.Param("id"); id != "" {
		row, ok := a.accounts[id]
		if !ok {
			failure(c, 404, "not_found", "测试账号不存在。")
			return
		}
		c.JSON(200, gin.H{"code": "ok", "data": row, "message": "成功"})
		return
	}
	limit := 100
	if value := c.Query("limit"); value != "" {
		n, e := strconv.Atoi(value)
		if e != nil || n < 1 || n > 100 {
			failure(c, 400, "invalid_pagination", "limit 应为 1–100。")
			return
		}
		limit = n
	}
	ids := make([]string, 0, len(a.accounts))
	for id := range a.accounts {
		if id > c.Query("cursor") {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	var next any
	if len(ids) > limit {
		ids = ids[:limit]
		next = ids[len(ids)-1]
	}
	rows := make([]map[string]any, 0, len(ids))
	for _, id := range ids {
		rows = append(rows, a.accounts[id])
	}
	c.JSON(200, gin.H{"code": "ok", "data": gin.H{"items": rows, "next_cursor": next}, "message": "成功"})
}
func (a *App) remember(batch Batch) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, item := range batch.Items {
		if item.Type == "account.summary" {
			row := make(map[string]any)
			for k, v := range item.Data {
				row[k] = v
			}
			delete(row, "display_name")
			delete(row, "status")
			delete(row, "account_revision")
			row["id"] = item.ID
			row["revision"] = 1
			row["display"] = map[string]any{"name": item.Data["display_name"]}
			row["product_status"] = item.Data["status"]
			row["days"] = []any{}
			row["actions"] = []any{}
			row["next_day"] = nil
			row["timezone"] = "Asia/Shanghai"
			a.accounts[item.ID] = row
		} else {
			for k, v := range item.Data {
				a.accounts[item.ID][k] = v
			}
		}
	}
}
func (a *App) fake(c *gin.Context) {
	var input FakeRequest
	decoder := json.NewDecoder(c.Request.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		failure(c, 400, "invalid_request", "需要 count (1–250) 及可选 dry_run 布尔值。")
		return
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF || input.Count < 1 || input.Count > 250 {
		failure(c, 400, "invalid_request", "需要 count (1–250)，且仅支持一个 JSON 对象。")
		return
	}
	batch, err := fakeBatch(input.Count)
	if err != nil {
		failure(c, 500, "random_failed", "无法生成随机数据。")
		return
	}
	if c.FullPath() == "/test/fake-data" {
		c.JSON(200, batch)
		return
	}
	if a.client == nil {
		failure(c, 503, "business_not_configured", "尚未配置 Business Admin 收件地址。")
		return
	}
	dryRun := input.DryRun == nil || *input.DryRun
	ids := make([]string, 0, input.Count)
	for _, item := range batch.Items {
		if item.Type == "account.summary" {
			ids = append(ids, item.ID)
		}
	}
	unknown := func(message string) {
		c.AbortWithStatusJSON(502, gin.H{"code": "delivery_unknown", "message": message, "dry_run": dryRun, "account_ids": ids})
	}
	if !dryRun {
		a.remember(batch)
	}
	path := "/internal/v1/ingest/entities"
	if dryRun {
		path += "?dry_run=1"
	}
	raw, err := json.Marshal(batch)
	if err != nil {
		failure(c, 500, "encode_failed", "无法编码测试数据。")
		return
	}
	req, err := http.NewRequestWithContext(c.Request.Context(), http.MethodPost, strings.TrimRight(a.config.Business.Origin, "/")+path, bytes.NewReader(raw))
	if err != nil {
		failure(c, 500, "request_failed", "无法创建请求。")
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+a.businessToken)
	response, err := a.client.Do(req)
	if err != nil {
		unknown("未取得 Business Admin 回执；结果未知，未自动重发。")
		return
	}
	defer response.Body.Close()
	receipt, err := io.ReadAll(io.LimitReader(response.Body, (1<<20)+1))
	if err != nil || len(receipt) > 1<<20 || !json.Valid(receipt) {
		unknown("Business Admin 回执不完整或无效；结果未知，未自动重发。")
		return
	}
	status := 502
	code := "upstream_rejected"
	if response.StatusCode >= 200 && response.StatusCode < 300 {
		results, err := confirmedResults(receipt, len(batch.Items))
		if err != nil {
			unknown("Business Admin 回执缺项或无效；结果未知，未自动重发。")
			return
		}
		accepted := true
		for _, result := range results {
			if result.Result == "stale" || result.Result == "rejected" {
				accepted = false
			}
		}
		if accepted {
			status = 200
			code = "ok"
		} else {
			code = "items_rejected"
		}
	}
	c.JSON(status, gin.H{"code": code, "dry_run": dryRun, "account_ids": ids, "upstream_status": response.StatusCode, "receipt": json.RawMessage(receipt)})
}
func main() {
	path := flag.String("config", "config.local.json", "JSON configuration file")
	flag.Parse()
	raw, err := os.ReadFile(*path)
	if err != nil {
		log.Fatal(err)
	}
	var config Config
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err = d.Decode(&config); err != nil {
		log.Fatal(err)
	}
	a, t, err := newApp(config)
	if err != nil {
		log.Fatal(err)
	}
	stopSync, err := a.startAutoSync(context.Background())
	if err != nil {
		log.Fatal(err)
	}
	defer stopSync()
	gin.SetMode(gin.ReleaseMode)
	server := &http.Server{Addr: config.Listen, Handler: a.router(), TLSConfig: t, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 20 * time.Second, IdleTimeout: 30 * time.Second}
	for name, target := range a.targets {
		reverse := &http.Server{Addr: target.config.Listen, Handler: target.readbackRouter(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 20 * time.Second, IdleTimeout: 30 * time.Second}
		listener, err := net.Listen("tcp", target.config.Listen)
		if err != nil {
			log.Fatal(err)
		}
		log.Printf("Gin %s readback listening on %s", name, target.config.Listen)
		go func() { log.Fatal(reverse.Serve(listener)) }()
	}
	log.Printf("Gin test client listening on %s (%s)", config.Listen, config.Transport.Mode)
	if t == nil {
		err = server.ListenAndServe()
	} else {
		err = server.ListenAndServeTLS("", "")
	}
	log.Fatal(err)
}
