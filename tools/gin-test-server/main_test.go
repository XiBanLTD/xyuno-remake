package main

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func testConfig(t *testing.T) Config {
	t.Helper()
	c := Config{Listen: "127.0.0.1:0", Transport: Transport{Mode: "plain"}}
	c.TokenFile = filepath.Join(t.TempDir(), "server.token")
	if err := os.WriteFile(c.TokenFile, []byte("01234567890123456789012345678901"), 0600); err != nil {
		t.Fatal(err)
	}
	return c
}
func call(t *testing.T, a *App, path, body string, auth bool) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest("POST", path, bytes.NewBufferString(body))
	r.Header.Set("Content-Type", "application/json")
	if auth {
		r.Header.Set("Authorization", "Bearer "+a.token)
	}
	w := httptest.NewRecorder()
	a.router().ServeHTTP(w, r)
	return w
}
func TestPushReceiptAndReadback(t *testing.T) {
	for _, kind := range []string{"accepted", "rejected", "missing", "duplicate-index", "invalid-result", "non-json", "http-error"} {
		t.Run(kind, func(t *testing.T) {
			dryRun := false
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/internal/v1/ingest/entities" {
					t.Error(r.URL.Path)
				}
				dryRun = r.URL.Query().Get("dry_run") == "1"
				if r.Header.Get("Authorization") != "Bearer 01234567890123456789012345678901" {
					t.Error("missing bearer")
				}
				var b Batch
				if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
					t.Error(err)
				}
				if len(b.Items) != 4 {
					t.Error(len(b.Items))
				}
				if kind == "non-json" {
					fmt.Fprint(w, "<html>")
					return
				}
				if kind == "http-error" {
					w.WriteHeader(403)
					fmt.Fprint(w, `{"code":"forbidden","data":null}`)
					return
				}
				results := []map[string]any{}
				for i := range b.Items {
					index := i
					result := "accepted"
					if kind == "duplicate-index" {
						index = 0
					}
					if kind == "rejected" && i == 1 {
						result = "rejected"
					}
					if kind == "invalid-result" {
						result = "nonsense"
					}
					results = append(results, map[string]any{"index": index, "result": result})
				}
				if kind == "missing" {
					results = results[:1]
				}
				json.NewEncoder(w).Encode(map[string]any{"code": "ok", "data": map[string]any{"results": results}})
			}))
			defer upstream.Close()
			c := testConfig(t)
			c.Business.Origin = upstream.URL
			c.Business.TokenFile = c.TokenFile
			c.Business.Transport.Mode = "plain"
			a, _, err := newApp(c)
			if err != nil {
				t.Fatal(err)
			}
			w := call(t, a, "/test/push", `{"count":2}`, true)
			want := 502
			if kind == "accepted" {
				want = 200
			}
			if w.Code != want {
				t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
			}
			if !dryRun {
				t.Fatal("must default to dry run")
			}
			if len(a.accounts) != 0 {
				t.Fatal("dry run must not retain accounts")
			}
			var receipt struct {
				IDs []string `json:"account_ids"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &receipt); err != nil {
				t.Fatal(err)
			}
			if len(receipt.IDs) != 2 {
				t.Fatal("missing reconciliation IDs")
			}
			if kind != "accepted" {
				return
			}
			w = call(t, a, "/test/push", `{"count":2,"dry_run":false}`, true)
			if w.Code != 200 || dryRun || len(a.accounts) != 2 {
				t.Fatal(w.Body.String())
			}
			json.Unmarshal(w.Body.Bytes(), &receipt)
			req := httptest.NewRequest("GET", "/internal/v1/business-admin/product/accounts/"+receipt.IDs[0], nil)
			req.Header.Set("Authorization", "Bearer "+a.token)
			req.Header.Set("X-Review-Actor", base64.RawURLEncoding.EncodeToString([]byte(`{"id":"system:user-sync","role":"superadmin","tenant_id":null}`)))
			out := httptest.NewRecorder()
			a.router().ServeHTTP(out, req)
			if out.Code != 200 {
				t.Fatal(out.Body.String())
			}
			var detail struct {
				Data struct {
					ID string `json:"id"`
				}
			}
			json.Unmarshal(out.Body.Bytes(), &detail)
			if detail.Data.ID != receipt.IDs[0] {
				t.Fatal("mismatched detail")
			}
		})
	}
}
func TestBoundaries(t *testing.T) {
	c := testConfig(t)
	a, _, err := newApp(c)
	if err != nil {
		t.Fatal(err)
	}
	if call(t, a, "/test/fake-data", `{"count":1}`, false).Code != 401 {
		t.Fatal("no authentication")
	}
	for _, body := range []string{`{"count":0}`, `{"count":251}`, `{"count":1,"typo":1}`, `{"count":1} {}`, `{"count":1,"dry_run":"false"}`} {
		if call(t, a, "/test/fake-data", body, true).Code != 400 {
			t.Fatal(body)
		}
	}
	for _, origin := range []string{"http://example.com", "http://127.0.0.1/a", "http://127.0.0.1?x=1", "https://127.0.0.1"} {
		c.Business.Origin = origin
		c.Business.Transport.Mode = "plain"
		c.Business.TokenFile = c.TokenFile
		if _, _, err := newApp(c); err == nil {
			t.Fatal(origin)
		}
	}
	c = testConfig(t)
	c.Listen = "0.0.0.0:18380"
	if _, _, err := newApp(c); err == nil {
		t.Fatal("remote listener must be opt in")
	}
}
func certFiles(t *testing.T) Transport {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "localhost"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), DNSNames: []string{"localhost"}, IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth}}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyBytes, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	cert := filepath.Join(dir, "cert.pem")
	private := filepath.Join(dir, "key.pem")
	os.WriteFile(cert, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0600)
	os.WriteFile(private, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyBytes}), 0600)
	return Transport{Cert: cert, Key: private, CA: cert, ServerName: "localhost"}
}
func TestTLSAndMTLSBothDirections(t *testing.T) {
	for _, mode := range []string{"tls", "mtls"} {
		t.Run(mode, func(t *testing.T) {
			material := certFiles(t)
			material.Mode = mode
			serverTLS, err := tlsConfig(material, true)
			if err != nil {
				t.Fatal(err)
			}
			listener := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if mode == "mtls" && len(r.TLS.PeerCertificates) == 0 {
					t.Error("no client certificate")
				}
				fmt.Fprint(w, `{"code":"ok","data":{"results":[{"index":0,"result":"accepted"},{"index":1,"result":"accepted"}]}}`)
			}))
			listener.TLS = serverTLS
			listener.StartTLS()
			defer listener.Close()
			c := testConfig(t)
			c.Transport = material
			c.Business.Origin = listener.URL
			c.Business.TokenFile = c.TokenFile
			c.Business.Transport = material
			a, inbound, err := newApp(c)
			if err != nil {
				t.Fatal(err)
			}
			w := call(t, a, "/test/push", `{"count":1}`, true)
			if w.Code != 200 {
				t.Fatal(w.Body.String())
			}
			clientTLS, err := tlsConfig(material, false)
			if err != nil {
				t.Fatal(err)
			}
			client := &http.Client{Transport: &http.Transport{TLSClientConfig: clientTLS}}
			ginServer := httptest.NewUnstartedServer(a.router())
			ginServer.TLS = inbound
			ginServer.StartTLS()
			defer ginServer.Close()
			response, err := client.Get(ginServer.URL + "/healthz")
			if err != nil {
				t.Fatal(err)
			}
			io.Copy(io.Discard, response.Body)
			response.Body.Close()
			if response.StatusCode != 200 {
				t.Fatal(response.StatusCode)
			}
			if mode == "mtls" {
				noCert := clientTLS.Clone()
				noCert.Certificates = nil
				badClient := &http.Client{Transport: &http.Transport{TLSClientConfig: noCert}}
				if resp, err := badClient.Get(ginServer.URL + "/healthz"); err == nil {
					resp.Body.Close()
					t.Fatal("mtls accepted no client certificate")
				}
			}
			wrong := clientTLS.Clone()
			wrong.ServerName = "wrong.example"
			badClient := &http.Client{Transport: &http.Transport{TLSClientConfig: wrong}}
			if resp, err := badClient.Get(ginServer.URL + "/healthz"); err == nil {
				resp.Body.Close()
				t.Fatal("accepted incorrect server name")
			}
		})
	}
}

func TestTargetIsolation(t *testing.T) {
	c := testConfig(t)
	c.Targets = map[string]TargetConfig{}
	received := map[string]int{}
	for _, name := range []string{"v0", "v1"} {
		name := name
		upstreamToken := "outbound-" + name + "-01234567890123456789012345678901"
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer "+upstreamToken {
				t.Error("wrong outbound credential")
			}
			if r.URL.Path != "/internal/v1/ingest/entities" {
				t.Error("wrong path")
			}
			var batch Batch
			if err := json.NewDecoder(r.Body).Decode(&batch); err != nil {
				t.Error(err)
			}
			if r.URL.Query().Get("dry_run") != "1" {
				received[name] += len(batch.Items)
			}
			results := []map[string]any{}
			for i := range batch.Items {
				results = append(results, map[string]any{"index": i, "result": "accepted"})
			}
			json.NewEncoder(w).Encode(map[string]any{"code": "ok", "data": map[string]any{"results": results}})
		}))
		defer upstream.Close()
		target := TargetConfig{ReadbackListen: map[string]string{"v0": "127.0.0.1:18401", "v1": "127.0.0.1:18291"}[name], Business: BusinessConfig{Origin: upstream.URL, Transport: Transport{Mode: "plain"}}}
		target.TokenFile = filepath.Join(t.TempDir(), "read.token")
		target.Business.TokenFile = filepath.Join(t.TempDir(), "out.token")
		os.WriteFile(target.TokenFile, []byte("read-"+name+"-01234567890123456789012345678901"), 0600)
		os.WriteFile(target.Business.TokenFile, []byte(upstreamToken), 0600)
		c.Targets[name] = target
	}
	a, _, err := newApp(c)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"v0", "v1"} {
		dry := call(t, a, "/test/push/"+name, `{"count":1}`, true)
		if dry.Code != 200 || len(a.targets[name].accounts) != 0 || received[name] != 0 {
			t.Fatal("dry run changed data", dry.Body.String())
		}
		result := call(t, a, "/test/push/"+name, `{"count":1,"dry_run":false}`, true)
		if result.Code != 200 || received[name] != 2 {
			t.Fatal(result.Body.String())
		}
		var receipt struct {
			IDs []string `json:"account_ids"`
		}
		json.Unmarshal(result.Body.Bytes(), &receipt)
		for other, target := range a.targets {
			read := func(token string, path string) *httptest.ResponseRecorder {
				r := httptest.NewRequest("GET", path, nil)
				r.Header.Set("Authorization", "Bearer "+token)
				r.Header.Set("X-Review-Actor", base64.RawURLEncoding.EncodeToString([]byte(`{"id":"system:user-sync","role":"superadmin","tenant_id":null}`)))
				w := httptest.NewRecorder()
				target.readbackRouter().ServeHTTP(w, r)
				return w
			}
			path := "/internal/v1/business-admin/product/accounts/" + receipt.IDs[0]
			want := 404
			if other == name {
				want = 200
			}
			if w := read(target.token, path); w.Code != want {
				t.Fatalf("%s read %s: %d %s", other, name, w.Code, w.Body.String())
			}
			if read(a.token, path).Code != 401 {
				t.Fatal("management bearer accepted by readback")
			}
			if read(a.targets[name].token, path).Code != map[bool]int{true: want, false: 401}[other == name] {
				t.Fatal("target bearer isolation")
			}
			if read(target.token, "/test/push").Code != 404 {
				t.Fatal("readback exposed test endpoint")
			}
		}
	}
	if len(a.accounts) != 0 {
		t.Fatal("target accounts leaked into default")
	}
	if call(t, a, "/test/push/missing", `{"count":1}`, true).Code != 404 {
		t.Fatal("unknown target")
	}
	if call(t, a, "/test/push/v0", `{"count":1,"origin":"http://evil.invalid"}`, true).Code != 400 {
		t.Fatal("arbitrary target override")
	}
	r := httptest.NewRequest("POST", "/test/push/v0", bytes.NewBufferString(`{"count":1}`))
	r.Header.Set("Authorization", "Bearer "+a.targets["v0"].token)
	w := httptest.NewRecorder()
	a.router().ServeHTTP(w, r)
	if w.Code != 401 {
		t.Fatal("readback bearer triggered push")
	}
}

func TestTargetConfigurationBoundaries(t *testing.T) {
	c := testConfig(t)
	token := filepath.Join(t.TempDir(), "read.token")
	os.WriteFile(token, []byte("read-only-01234567890123456789012345678901"), 0600)
	for _, address := range []string{"0.0.0.0:18401", "localhost:18401", "192.0.2.1:18401", c.Listen} {
		c.Targets = map[string]TargetConfig{"v0": {TokenFile: token, ReadbackListen: address}}
		if _, _, err := newApp(c); err == nil {
			t.Errorf("accepted readback address %s", address)
		}
	}
	c.Targets = map[string]TargetConfig{"other": {TokenFile: token, ReadbackListen: "127.0.0.1:18401"}}
	if _, _, err := newApp(c); err == nil {
		t.Error("accepted unknown target")
	}
	c.Targets = map[string]TargetConfig{"v0": {TokenFile: c.TokenFile, ReadbackListen: "127.0.0.1:18401"}}
	if _, _, err := newApp(c); err == nil {
		t.Error("accepted management bearer as readback bearer")
	}
	c.Targets = map[string]TargetConfig{"v0": {TokenFile: token, ReadbackListen: "127.0.0.1:18401"}, "v1": {TokenFile: token, ReadbackListen: "127.0.0.1:18401"}}
	if _, _, err := newApp(c); err == nil {
		t.Error("accepted shared readback listener")
	}
}
