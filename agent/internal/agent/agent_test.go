package agent

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/trinityrrocha/fullpassword/agent/internal/signing"
	"github.com/trinityrrocha/fullpassword/agent/internal/store"
)

// fakeServer speaks the protocol of docs/monitor-agents.md and verifies every signed request the way the real server does.
type fakeServer struct {
	t          *testing.T
	mu         sync.Mutex
	srv        *httptest.Server
	instID     string
	pub        ed25519.PublicKey
	priv       ed25519.PrivateKey
	agentID    string
	agentKey   ed25519.PublicKey
	state      string
	revision   int64
	settings   map[string]any
	badSig     bool
	beats      []map[string]any
	seenNonces map[string]bool
	enrolls    int
	lastInvite string
	revoke     bool
}

func newFake(t *testing.T) *fakeServer {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	f := &fakeServer{t: t, instID: "inst-1", pub: pub, priv: priv, agentID: "33333333-3333-3333-3333-333333333333", state: "pending", seenNonces: map[string]bool{}}
	f.srv = httptest.NewServer(http.HandlerFunc(f.handle))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeServer) instance() map[string]any {
	return map[string]any{"api_version": 1, "instance_id": f.instID, "public_key": base64.StdEncoding.EncodeToString(f.pub)}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (f *fakeServer) handle(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	body, _ := io.ReadAll(r.Body)
	switch r.URL.Path {
	case "/api/monitor/agent/instance":
		writeJSON(w, 200, f.instance())
	case "/api/monitor/agent/enroll":
		var in map[string]any
		_ = json.Unmarshal(body, &in)
		f.enrolls++
		f.lastInvite, _ = in["invite"].(string)
		raw, _ := base64.StdEncoding.DecodeString(in["public_key"].(string))
		f.agentKey = ed25519.PublicKey(raw)
		writeJSON(w, 201, map[string]any{"agent_id": f.agentID, "state": "pending", "instance": f.instance()})
	case "/api/monitor/agent/heartbeat":
		if !f.verify(r, body) {
			writeJSON(w, 401, map[string]any{"code": "MONITOR_AGENT_UNAUTHORIZED", "error": "Não autorizado."})
			return
		}
		if f.revoke {
			writeJSON(w, 403, map[string]any{"code": "MONITOR_AGENT_REVOKED", "error": "revogado", "state": "revoked"})
			return
		}
		var in map[string]any
		_ = json.Unmarshal(body, &in)
		f.beats = append(f.beats, in)
		reply := map[string]any{"state": f.state, "server_time": time.Now().UTC().Format(time.RFC3339)}
		if f.state == "approved" {
			reply["desired_revision"] = f.revision
			applied, has := in["applied_revision"].(float64)
			if !has || int64(applied) != f.revision {
				reply["config"] = f.signedConfig()
			}
		}
		writeJSON(w, 200, reply)
	default:
		http.NotFound(w, r)
	}
}

func (f *fakeServer) signedConfig() map[string]any {
	settings := f.settings
	msg, _ := signing.ConfigMessage(f.agentID, f.revision, settings)
	sig := ed25519.Sign(f.priv, msg)
	if f.badSig {
		sig[0] ^= 0xff
	}
	return map[string]any{"revision": f.revision, "settings": settings, "signature": base64.StdEncoding.EncodeToString(sig)}
}

func (f *fakeServer) verify(r *http.Request, body []byte) bool {
	if r.Header.Get("X-FP-Agent") != f.agentID {
		return false
	}
	ts, nonce := r.Header.Get("X-FP-Timestamp"), r.Header.Get("X-FP-Nonce")
	n, err := strconv.ParseInt(ts, 10, 64)
	if err != nil || len(ts) != 10 || time.Since(time.Unix(n, 0)) > 120*time.Second || f.seenNonces[nonce] {
		return false
	}
	sig, err := base64.StdEncoding.DecodeString(r.Header.Get("X-FP-Signature"))
	if err != nil || !ed25519.Verify(f.agentKey, signing.Message(r.Method, r.URL.RequestURI(), ts, nonce, body), sig) {
		return false
	}
	f.seenNonces[nonce] = true
	return true
}

func setup(t *testing.T, f *fakeServer) (*Agent, *store.Store) {
	st, err := store.New(t.TempDir(), store.DefaultProtector())
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SaveConfig(store.Config{ServerURL: f.srv.URL, Invite: "fpmi_TESTINVITE"}); err != nil {
		t.Fatal(err)
	}
	return newAgent(t, st, f), st
}

func newAgent(t *testing.T, st *store.Store, f *fakeServer) *Agent {
	u, _ := url.Parse(f.srv.URL)
	return New(st, u, "0.0.0-test", slog.New(slog.NewTextHandler(io.Discard, nil)))
}

func settings(t *testing.T, s string) map[string]any {
	var m map[string]any
	dec := json.NewDecoder(strings.NewReader(s))
	dec.UseNumber()
	if err := dec.Decode(&m); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestEnrollsThenWaitsForApprovalSendingOnlyPresence(t *testing.T) {
	f := newFake(t)
	a, st := setup(t, f)
	if err := a.Run(context.Background(), 1); err != nil {
		t.Fatal(err)
	}
	if f.enrolls != 1 || f.lastInvite != "fpmi_TESTINVITE" || len(f.beats) != 1 {
		t.Fatalf("enrolls=%d invite=%q beats=%d", f.enrolls, f.lastInvite, len(f.beats))
	}
	if cfg, _ := st.LoadConfig(); cfg.Invite != "" {
		t.Fatal("the one-use invite must not stay on disk")
	}
	id, _ := st.LoadIdentity()
	if id.AgentID != f.agentID || id.InstanceID != "inst-1" {
		t.Fatalf("identity not pinned: %+v", id)
	}
	if s, _ := st.LoadState(); s.Seq != 1 || s.ServerState != "pending" || s.Applied != nil {
		t.Fatalf("state %+v", s)
	}
}

func TestAppliesASignedConfigurationAndReportsIt(t *testing.T) {
	f := newFake(t)
	a, st := setup(t, f)
	_ = a.Run(context.Background(), 1)
	f.state, f.revision, f.settings = "approved", 1, settings(t, `{"heartbeat_interval":45,"enable_ping":true,"ping_targets":["1.1.1.1"]}`)
	if err := a.Run(context.Background(), 1); err != nil {
		t.Fatal(err)
	}
	s, _ := st.LoadState()
	if s.Applied == nil || s.Applied.Revision != 1 || s.ApplyState != "applied" {
		t.Fatalf("not applied: %+v", s)
	}
	if a.interval(s) != 45*time.Second {
		t.Fatalf("heartbeat interval from the configuration: %v", a.interval(s))
	}
	if err := a.Run(context.Background(), 1); err != nil {
		t.Fatal(err)
	}
	last := f.beats[len(f.beats)-1]
	if last["applied_revision"] != float64(1) || last["apply_state"] != "applied" {
		t.Fatalf("the next heartbeat must report the revision: %v", last)
	}
}

func TestRefusesBadSignatureAndUnknownKeysKeepingTheLastValid(t *testing.T) {
	f := newFake(t)
	a, st := setup(t, f)
	_ = a.Run(context.Background(), 1)
	f.state, f.revision, f.settings = "approved", 1, settings(t, `{"heartbeat_interval":30}`)
	_ = a.Run(context.Background(), 1)

	f.revision, f.settings, f.badSig = 2, settings(t, `{"heartbeat_interval":60}`), true
	_ = a.Run(context.Background(), 1)
	s, _ := st.LoadState()
	if s.Applied.Revision != 1 || s.ApplyState != "rejected" || s.ApplyError != "invalid signature" {
		t.Fatalf("a forged configuration must be refused: %+v", s)
	}

	f.badSig, f.revision, f.settings = false, 3, settings(t, `{"run_script":"calc.exe"}`)
	_ = a.Run(context.Background(), 1)
	s, _ = st.LoadState()
	if s.Applied.Revision != 1 || s.ApplyState != "rejected" {
		t.Fatalf("a correctly signed but unknown parameter must be refused: %+v", s)
	}

	f.revision, f.settings = 0, settings(t, `{"heartbeat_interval":30}`) // older than the one in use
	_ = a.Run(context.Background(), 1)
	if s, _ = st.LoadState(); s.Applied.Revision != 1 || s.ApplyState != "rejected" {
		t.Fatalf("older revisions are refused: %+v", s)
	}

	f.revision, f.settings = 4, settings(t, `{"heartbeat_interval":20}`)
	_ = a.Run(context.Background(), 1)
	if s, _ = st.LoadState(); s.Applied.Revision != 4 || s.ApplyState != "applied" {
		t.Fatalf("a good configuration after refusals applies: %+v", s)
	}
}

func TestSequenceNeverRepeatsAcrossRestarts(t *testing.T) {
	f := newFake(t)
	a, st := setup(t, f)
	_, _ = a.Step(context.Background())
	_, _ = a.Step(context.Background())
	b := newAgent(t, st, f) // a restart: new process, same state directory
	_ = b.Run(context.Background(), 1)
	var last float64
	for i, beat := range f.beats {
		if beat["seq"].(float64) <= last {
			t.Fatalf("beat %d repeated or lowered the sequence: %v", i, f.beats)
		}
		last = beat["seq"].(float64)
	}
	if f.beats[0]["boot_id"] == f.beats[len(f.beats)-1]["boot_id"] {
		t.Fatal("a restart is a new boot id")
	}
}

func TestStopsForGoodWhenRevoked(t *testing.T) {
	f := newFake(t)
	a, st := setup(t, f)
	_ = a.Run(context.Background(), 1)
	f.revoke = true
	if err := a.Run(context.Background(), 1); !errors.Is(err, ErrRevoked) {
		t.Fatalf("got %v", err)
	}
	if s, _ := st.LoadState(); !s.Revoked {
		t.Fatal("revoked must be remembered")
	}
	before := len(f.beats)
	f.srv.Close() // a revoked agent must not even try to reach the server again
	if _, err := newAgent(t, st, f).Step(context.Background()); !errors.Is(err, ErrRevoked) || len(f.beats) != before {
		t.Fatalf("revoked agents stay silent: %v", err)
	}
}

func TestRefusesAnotherInstallationBehindTheSameAddress(t *testing.T) {
	f := newFake(t)
	a, st := setup(t, f)
	_ = a.Run(context.Background(), 1)
	beats := len(f.beats)
	f.instID = "someone-else" // the address now answers as a different installation
	if _, err := newAgent(t, st, f).Step(context.Background()); err == nil || len(f.beats) != beats {
		t.Fatalf("must not send anything to another installation: %v", err)
	}
}

func TestRetriesEnrolmentWithTheSameKeyAfterACrash(t *testing.T) {
	f := newFake(t)
	a, st := setup(t, f)
	f.srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { // first enrolment fails after the key was saved
		if r.URL.Path == "/api/monitor/agent/enroll" {
			writeJSON(w, 403, map[string]any{"code": "MONITOR_ENROLL_DENIED", "error": "negado"})
			return
		}
		f.handle(w, r)
	})
	if _, err := a.Step(context.Background()); err == nil {
		t.Fatal("expected the enrolment to fail")
	}
	first, _ := st.LoadIdentity()
	if first.PublicKey == "" || first.AgentID != "" {
		t.Fatalf("the key must be saved before enrolling: %+v", first)
	}
	f.srv.Config.Handler = http.HandlerFunc(f.handle)
	if err := newAgent(t, st, f).Run(context.Background(), 1); err != nil {
		t.Fatal(err)
	}
	if second, _ := st.LoadIdentity(); second.PublicKey != first.PublicKey || second.AgentID == "" {
		t.Fatal("the retry must reuse the same key")
	}
}
