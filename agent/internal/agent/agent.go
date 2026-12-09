// Package agent is the heartbeat loop: enrol once, then report presence and apply the signed configuration the server hands back.
package agent

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/url"
	"time"

	"github.com/trinityrrocha/fullpassword/agent/internal/client"
	"github.com/trinityrrocha/fullpassword/agent/internal/signing"
	"github.com/trinityrrocha/fullpassword/agent/internal/store"
	"github.com/trinityrrocha/fullpassword/agent/internal/sysinfo"
	"github.com/trinityrrocha/fullpassword/agent/internal/telemetry"
	"github.com/trinityrrocha/fullpassword/agent/internal/validate"
)

const (
	DefaultHeartbeat = 30 * time.Second
	maxBackoff       = 5 * time.Minute
)

// ErrRevoked means the server revoked this identity. The agent stops for good: a revoked agent never talks again.
var ErrRevoked = errors.New("agent revoked by the server")

type Agent struct {
	Store   *store.Store
	Server  *url.URL
	Version string
	Log     *slog.Logger
	Client  *client.Client // optional; built from Server when nil
	BootID  string
	// Tel collects and uploads telemetry apart from the heartbeat. Optional: nil means presence only.
	Tel *telemetry.Runner

	telFor          string
	lastReenroll    time.Time
	instanceChecked bool
	failures        int
}

func New(st *store.Store, server *url.URL, version string, log *slog.Logger) *Agent {
	boot := make([]byte, 16)
	_, _ = rand.Read(boot)
	return &Agent{Store: st, Server: server, Version: version, Log: log, BootID: hex.EncodeToString(boot)}
}

func (a *Agent) api() *client.Client {
	if a.Client == nil {
		a.Client = client.New(a.Server)
	}
	return a.Client
}

// noteEnrollRefusal records WHY the server said no, when it said no on purpose (403: invite invalid, expired, used or window closed), so the
// installer can tell the person at once instead of leaving a service that retries forever. Network errors are not refusals.
func (a *Agent) noteEnrollRefusal(err error) {
	var apiErr *client.APIError
	if !errors.As(err, &apiErr) || apiErr.Status != 403 {
		return
	}
	st, _ := a.Store.LoadState()
	st.EnrollError = apiErr.Code
	if st.EnrollError == "" {
		st.EnrollError = "refused"
	}
	_ = a.Store.SaveState(st)
}

func (a *Agent) clearEnrollRefusal() {
	if st, err := a.Store.LoadState(); err == nil && st.EnrollError != "" {
		st.EnrollError = ""
		_ = a.Store.SaveState(st)
	}
}

// ensureIdentity returns the identity, enrolling the first time. The key is saved BEFORE enrolling, so a crash in between
// retries with the same key (the server answers the same agent) instead of burning another invite.
func (a *Agent) ensureIdentity(ctx context.Context) (store.Identity, ed25519.PrivateKey, error) {
	id, err := a.Store.LoadIdentity()
	if err == nil && id.AgentID != "" {
		key, kerr := a.Store.PrivateKey(id)
		return id, key, kerr
	}
	var key ed25519.PrivateKey
	if err == nil && id.PrivateKeySealed != "" {
		if key, err = a.Store.PrivateKey(id); err != nil {
			return id, nil, err
		}
	} else {
		if id, key, err = a.Store.NewKey(); err != nil {
			return id, nil, err
		}
	}
	inst, err := a.api().Instance(ctx)
	if err != nil {
		return id, nil, fmt.Errorf("contacting the server: %w", err)
	}
	if _, perr := signing.ParsePublicKey(inst.PublicKey); perr != nil || inst.InstanceID == "" {
		return id, nil, errors.New("the server sent an invalid installation key")
	}
	if id.InstanceID != "" && (id.InstanceID != inst.InstanceID || id.InstanceKey != inst.PublicKey) {
		return id, nil, errors.New("this server is not the installation this agent was prepared for")
	}
	id.InstanceID, id.InstanceKey = inst.InstanceID, inst.PublicKey
	if err := a.Store.SaveIdentity(id); err != nil {
		return id, nil, err
	}
	cfg, _ := a.Store.LoadConfig()
	res, err := a.api().Enroll(ctx, client.EnrollRequest{Invite: cfg.Invite, PublicKey: id.PublicKey, Hostname: sysinfo.Hostname(), OS: sysinfo.OSName, OSVersion: sysinfo.OSVersion(), AgentVersion: a.Version})
	if err != nil {
		a.noteEnrollRefusal(err)
		return id, nil, fmt.Errorf("enrolling: %w", err)
	}
	a.clearEnrollRefusal()
	if res.Instance.InstanceID != id.InstanceID || res.Instance.PublicKey != id.InstanceKey {
		return id, nil, errors.New("the installation changed during enrolment; refusing")
	}
	id.AgentID = res.AgentID
	if err := a.Store.SaveIdentity(id); err != nil {
		return id, nil, err
	}
	if cfg.Invite != "" { // one-use: it is spent, do not keep it around
		cfg.Invite = ""
		_ = a.Store.SaveConfig(cfg)
	}
	a.Log.Info("enrolled; waiting for approval in the panel", "agent_id", res.AgentID, "fingerprint", signing.Fingerprint(ed25519.PublicKey(mustKey(id.PublicKey))))
	return id, key, nil
}

func mustKey(b64 string) []byte { raw, _ := base64.StdEncoding.DecodeString(b64); return raw }

// checkInstance runs once per process: the server behind the configured address must still be the pinned installation.
func (a *Agent) checkInstance(ctx context.Context, id store.Identity) error {
	if a.instanceChecked {
		return nil
	}
	inst, err := a.api().Instance(ctx)
	if err != nil {
		return err
	}
	if inst.InstanceID != id.InstanceID || inst.PublicKey != id.InstanceKey {
		return errors.New("the server is not the installation this agent was enrolled with; not sending anything")
	}
	a.instanceChecked = true
	return nil
}

// Step does one cycle and returns how long to wait before the next one.
func (a *Agent) Step(ctx context.Context) (time.Duration, error) {
	st, err := a.Store.LoadState()
	if err != nil {
		return 0, fmt.Errorf("reading state: %w", err)
	}
	if st.Revoked {
		return 0, ErrRevoked
	}
	id, key, err := a.ensureIdentity(ctx)
	if err != nil {
		return 0, err
	}
	st.EnrollError = "" // enrolled: this cycle saves its own copy of the state, which must not bring an old refusal back
	if err := a.checkInstance(ctx, id); err != nil {
		return 0, err
	}
	pinned, err := signing.ParsePublicKey(id.InstanceKey)
	if err != nil {
		return 0, err
	}
	c := a.api()
	c.AgentID, c.Key = id.AgentID, key

	// The sequence is saved BEFORE it is sent: after a crash the next number is higher, never a repeat (a repeat reads as a cloned machine).
	st.Seq++
	if err := a.Store.SaveState(st); err != nil {
		return 0, fmt.Errorf("saving state: %w", err)
	}
	req := client.HeartbeatRequest{
		Seq: st.Seq, BootID: a.BootID, Hostname: sysinfo.Hostname(), OS: sysinfo.OSName, OSVersion: sysinfo.OSVersion(),
		AgentVersion: a.Version, LocalIPs: sysinfo.LocalIPs(), ApplyState: st.ApplyState, ApplyError: st.ApplyError,
	}
	if st.Applied != nil {
		rev := st.Applied.Revision
		req.AppliedRevision = &rev
	}
	res, err := c.Heartbeat(ctx, req)
	if err != nil {
		var apiErr *client.APIError
		if errors.As(err, &apiErr) && apiErr.Code == "MONITOR_AGENT_REVOKED" {
			st.Revoked, st.ServerState = true, "revoked"
			_ = a.Store.SaveState(st)
			return 0, ErrRevoked
		}
		if errors.As(err, &apiErr) && apiErr.Status == 401 {
			return a.unauthorized(ctx, &st, id, apiErr)
		}
		return 0, err
	}
	st.ServerState, st.LastHeartbeat = res.State, time.Now().UTC().Format(time.RFC3339)
	if res.Duplicate {
		a.Log.Warn("the server suspended this identity: the same agent identity was seen with a lower sequence (cloned or restored machine)")
	}
	applied := false
	if res.Config != nil && res.State == "approved" {
		applied = a.applyConfig(&st, id, pinned, res.Config)
	}
	if err := a.Store.SaveState(st); err != nil {
		return 0, fmt.Errorf("saving state: %w", err)
	}
	a.feedTelemetry(st, id, key)
	a.failures = 0
	if applied {
		return 2 * time.Second, nil
	}
	return jitter(a.interval(st)), nil
}

// maxClockSkew is a little under the server's window (120 s): beyond it the signature fails only because of the clock.
const maxClockSkew = 100 * time.Second

// unauthorized handles a 401 to a signed request. The server answers the same 401 for a bad signature, a wrong clock and an identity it
// does not know (the computer was removed from the panel), so the agent tells them apart: it checks its clock against the server's and,
// when the clock is fine, enrols again with the SAME key. The same key means a server that still knows it answers the same agent, and one that
// forgot it creates a new one; either way no identity is invented and no invite is used without being asked for.
func (a *Agent) unauthorized(ctx context.Context, st *store.State, id store.Identity, apiErr *client.APIError) (time.Duration, error) {
	if !apiErr.ServerDate.IsZero() {
		skew := time.Since(apiErr.ServerDate)
		if skew < 0 {
			skew = -skew
		}
		if skew > maxClockSkew {
			return 0, fmt.Errorf("this computer's clock differs from the server's by %s: fix the date and time of Windows (signed requests are refused beyond 2 minutes)", skew.Round(time.Second))
		}
	}
	if a.lastReenroll.IsZero() || time.Since(a.lastReenroll) >= reenrollEvery {
		a.lastReenroll = time.Now()
		switch ok, err := a.reenroll(ctx, st, id); {
		case err != nil:
			return 0, fmt.Errorf("the server does not recognise this computer (was it removed from the panel?) and enrolling again failed: %w", err)
		case ok:
			return 2 * time.Second, nil
		}
	}
	return 0, errors.New("the server did not accept the signature of this computer; if it was removed from the panel, install again with a new link")
}

const reenrollEvery = 10 * time.Minute

// reenroll registers the existing key again. It returns true when the server gave this computer a new identity.
func (a *Agent) reenroll(ctx context.Context, st *store.State, id store.Identity) (bool, error) {
	cfg, _ := a.Store.LoadConfig()
	res, err := a.api().Enroll(ctx, client.EnrollRequest{Invite: cfg.Invite, PublicKey: id.PublicKey, Hostname: sysinfo.Hostname(), OS: sysinfo.OSName, OSVersion: sysinfo.OSVersion(), AgentVersion: a.Version})
	if err != nil {
		return false, err
	}
	if res.Instance.InstanceID != id.InstanceID || res.Instance.PublicKey != id.InstanceKey {
		return false, errors.New("the installation changed during enrolment; refusing")
	}
	if res.AgentID == id.AgentID {
		return false, nil // the server knows it: the 401 was something else
	}
	old := id.AgentID
	id.AgentID = res.AgentID
	if err := a.Store.SaveIdentity(id); err != nil {
		return false, err
	}
	// A new identity starts clean: nothing was configured for it yet, and the old applied revision would not match.
	st.Applied, st.ApplyState, st.ApplyError, st.ServerState, st.LastHeartbeat = nil, "", "", "", ""
	if err := a.Store.SaveState(*st); err != nil {
		return false, err
	}
	if cfg.Invite != "" {
		cfg.Invite = ""
		_ = a.Store.SaveConfig(cfg)
	}
	a.Log.Info("the server did not know this computer (removed from the panel?); enrolled again with the same key", "old_agent_id", old, "agent_id", res.AgentID, "fingerprint", signing.Fingerprint(ed25519.PublicKey(mustKey(id.PublicKey))))
	return true, nil
}

// feedTelemetry hands the runner what it needs: the applied settings while the agent is approved (nil otherwise, which stops collection)
// and its own client, so the upload never shares state with the heartbeat.
func (a *Agent) feedTelemetry(st store.State, id store.Identity, key ed25519.PrivateKey) {
	if a.Tel == nil {
		return
	}
	if st.ServerState != "approved" || st.Applied == nil {
		a.Tel.SetSettings(nil)
		return
	}
	if a.telFor != id.AgentID {
		c := client.New(a.Server)
		c.AgentID, c.Key = id.AgentID, key
		a.Tel.SetSender(clientSender{c})
		a.telFor = id.AgentID
	}
	set := telemetry.SettingsFrom(st.Applied.Settings)
	a.Tel.SetSettings(&set)
}

// clientSender adapts the HTTP client to the runner. A 400 means the batch itself is invalid (it would never be accepted): drop it.
type clientSender struct{ c *client.Client }

func (s clientSender) Send(ctx context.Context, samples []telemetry.Sample) error {
	_, err := s.c.Telemetry(ctx, samples)
	var apiErr *client.APIError
	if errors.As(err, &apiErr) && apiErr.Status == 400 {
		return fmt.Errorf("%w: %s", telemetry.ErrRejected, apiErr.Message)
	}
	return err
}

// applyConfig verifies the server signature with the pinned key, re-validates the values and keeps the last valid configuration otherwise.
func (a *Agent) applyConfig(st *store.State, id store.Identity, pinned ed25519.PublicKey, cfg *client.ConfigPayload) bool {
	reject := func(reason string) bool {
		a.Log.Warn("configuration refused; keeping the last valid one", "revision", cfg.Revision, "reason", reason)
		st.ApplyState, st.ApplyError = "rejected", reason
		return false
	}
	if st.Applied != nil && cfg.Revision == st.Applied.Revision {
		return false
	}
	if st.Applied != nil && cfg.Revision < st.Applied.Revision {
		return reject("older revision than the one in use")
	}
	if err := signing.VerifyConfig(pinned, id.AgentID, cfg.Revision, cfg.Settings, cfg.Signature); err != nil {
		return reject("invalid signature")
	}
	if err := validate.Settings(cfg.Settings); err != nil {
		return reject(err.Error())
	}
	st.Applied = &store.SignedConfig{Revision: cfg.Revision, Settings: cfg.Settings, Signature: cfg.Signature}
	st.ApplyState, st.ApplyError = "applied", ""
	a.Log.Info("configuration applied", "revision", cfg.Revision)
	return true
}

func (a *Agent) interval(st store.State) time.Duration {
	if st.Applied != nil {
		if n, ok := st.Applied.Settings["heartbeat_interval"]; ok {
			if v, err := toInt(n); err == nil && v >= 10 && v <= 600 {
				return time.Duration(v) * time.Second
			}
		}
	}
	return DefaultHeartbeat
}

func toInt(v any) (int64, error) {
	type i64 interface{ Int64() (int64, error) }
	if n, ok := v.(i64); ok {
		return n.Int64()
	}
	return 0, errors.New("not a number")
}

// jitter spreads fleets: ±10 %.
func jitter(d time.Duration) time.Duration {
	span := int64(d) / 5
	if span <= 0 {
		return d
	}
	n, err := rand.Int(rand.Reader, big.NewInt(span))
	if err != nil {
		return d
	}
	return d - time.Duration(span/2) + time.Duration(n.Int64())
}

func (a *Agent) backoff() time.Duration {
	a.failures++
	d := 5 * time.Second
	for i := 1; i < a.failures && d < maxBackoff; i++ {
		d *= 2
	}
	if d > maxBackoff {
		d = maxBackoff
	}
	return jitter(d)
}

// Run loops until the context ends (nil) or the server revokes the agent (ErrRevoked). cycles > 0 stops after that many successful cycles, or at the first failure (tests, diagnostics).
func (a *Agent) Run(ctx context.Context, cycles int) error {
	done := 0
	if a.Tel != nil && cycles == 0 {
		telCtx, stopTel := context.WithCancel(ctx)
		finished := make(chan struct{})
		go func() { defer close(finished); a.Tel.Run(telCtx) }()
		defer func() { stopTel(); <-finished }()
	}
	for {
		wait, err := a.Step(ctx)
		switch {
		case errors.Is(err, ErrRevoked):
			a.Log.Error("this agent was revoked in the panel; it will not communicate again")
			return err
		case err != nil:
			if ctx.Err() != nil {
				return nil
			}
			if cycles > 0 { // bounded (test/diagnostic) runs report the failure instead of retrying forever
				return err
			}
			wait = a.backoff()
			a.Log.Warn("cycle failed; trying again", "error", err.Error(), "in", wait.Round(time.Second).String())
		default:
			done++
			if cycles > 0 && a.Tel != nil {
				a.Tel.Once(ctx) // a bounded run (diagnostics, tests) does not wait for the schedule
			}
			if cycles > 0 && done >= cycles {
				return nil
			}
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(wait):
		}
	}
}
