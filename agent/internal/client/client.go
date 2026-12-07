// Package client talks to /api/monitor/agent/* of the FullPassword server. Requests are signed with the agent key.
package client

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/trinityrrocha/fullpassword/agent/internal/signing"
)

const (
	maxResponse = 1 << 20
	apiBase     = "/api/monitor/agent"
)

// APIError is a structured refusal from the server.
type APIError struct {
	Status  int
	Code    string
	Message string
	State   string
	// ServerDate is the server's clock as told by the HTTP Date header (zero when absent). It tells a clock problem from an unknown identity.
	ServerDate time.Time
}

func (e *APIError) Error() string {
	return fmt.Sprintf("server answered %d %s: %s", e.Status, e.Code, e.Message)
}

type Instance struct {
	APIVersion int    `json:"api_version"`
	InstanceID string `json:"instance_id"`
	PublicKey  string `json:"public_key"`
}

type EnrollRequest struct {
	Invite       string `json:"invite,omitempty"`
	PublicKey    string `json:"public_key"`
	Hostname     string `json:"hostname"`
	OS           string `json:"os"`
	OSVersion    string `json:"os_version"`
	AgentVersion string `json:"agent_version"`
}

type EnrollResponse struct {
	AgentID  string   `json:"agent_id"`
	State    string   `json:"state"`
	Instance Instance `json:"instance"`
}

type HeartbeatRequest struct {
	Seq             int64    `json:"seq"`
	BootID          string   `json:"boot_id"`
	Hostname        string   `json:"hostname"`
	OS              string   `json:"os"`
	OSVersion       string   `json:"os_version"`
	AgentVersion    string   `json:"agent_version"`
	LocalIPs        []string `json:"local_ips"`
	AppliedRevision *int64   `json:"applied_revision,omitempty"`
	ApplyState      string   `json:"apply_state,omitempty"`
	ApplyError      string   `json:"apply_error,omitempty"`
}

type ConfigPayload struct {
	Revision  int64          `json:"revision"`
	Settings  map[string]any `json:"settings"`
	Signature string         `json:"signature"`
}

type HeartbeatResponse struct {
	State           string         `json:"state"`
	ServerTime      string         `json:"server_time"`
	DesiredRevision *int64         `json:"desired_revision"`
	Duplicate       bool           `json:"duplicate"`
	Config          *ConfigPayload `json:"config"`
}

type Client struct {
	Base    *url.URL
	HTTP    *http.Client
	AgentID string
	Key     ed25519.PrivateKey
	Now     func() time.Time
}

// New builds a client. Redirects are refused: a signed request must go exactly where it was addressed.
func New(base *url.URL) *Client {
	return &Client{
		Base: base,
		HTTP: &http.Client{
			Timeout:       20 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		Now: time.Now,
	}
}

func (c *Client) do(ctx context.Context, method, path string, body []byte, signed bool, out any) error {
	req, err := http.NewRequestWithContext(ctx, method, c.Base.String()+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if signed {
		if c.AgentID == "" || c.Key == nil {
			return errors.New("client: identity missing")
		}
		nonce, err := signing.Nonce()
		if err != nil {
			return err
		}
		ts := strconv.FormatInt(c.Now().Unix(), 10)
		req.Header.Set("X-FP-Agent", c.AgentID)
		req.Header.Set("X-FP-Timestamp", ts)
		req.Header.Set("X-FP-Nonce", nonce)
		req.Header.Set("X-FP-Signature", signing.Sign(c.Key, method, path, ts, nonce, body))
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxResponse))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		apiErr := &APIError{Status: resp.StatusCode}
		if d, err := http.ParseTime(resp.Header.Get("Date")); err == nil {
			apiErr.ServerDate = d
		}
		var parsed struct {
			Code    string `json:"code"`
			Error   string `json:"error"`
			Message string `json:"message"`
			State   string `json:"state"`
		}
		if json.Unmarshal(data, &parsed) == nil {
			apiErr.Code, apiErr.State = parsed.Code, parsed.State
			apiErr.Message = parsed.Error
			if apiErr.Message == "" {
				apiErr.Message = parsed.Message
			}
		}
		if apiErr.Message == "" {
			apiErr.Message = http.StatusText(resp.StatusCode)
		}
		return apiErr
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber() // settings keep their integers exactly: the signature covers their text form
	return dec.Decode(out)
}

func (c *Client) Instance(ctx context.Context) (Instance, error) {
	var out Instance
	err := c.do(ctx, http.MethodGet, apiBase+"/instance", nil, false, &out)
	return out, err
}

func (c *Client) Enroll(ctx context.Context, in EnrollRequest) (EnrollResponse, error) {
	body, err := json.Marshal(in)
	if err != nil {
		return EnrollResponse{}, err
	}
	var out EnrollResponse
	err = c.do(ctx, http.MethodPost, apiBase+"/enroll", body, false, &out)
	return out, err
}

func (c *Client) Heartbeat(ctx context.Context, in HeartbeatRequest) (HeartbeatResponse, error) {
	body, err := json.Marshal(in)
	if err != nil {
		return HeartbeatResponse{}, err
	}
	var out HeartbeatResponse
	err = c.do(ctx, http.MethodPost, apiBase+"/heartbeat", body, true, &out)
	return out, err
}

// TelemetryResponse is the server's account of a batch: stored, already known (a re-send) and refused as invalid.
type TelemetryResponse struct {
	Accepted  int `json:"accepted"`
	Duplicate int `json:"duplicate"`
	Rejected  int `json:"rejected"`
}

// Telemetry sends samples (already JSON-ready) in a signed request. It never uses the heartbeat sequence.
func (c *Client) Telemetry(ctx context.Context, samples any) (TelemetryResponse, error) {
	body, err := json.Marshal(map[string]any{"samples": samples})
	if err != nil {
		return TelemetryResponse{}, err
	}
	var out TelemetryResponse
	err = c.do(ctx, http.MethodPost, apiBase+"/telemetry", body, true, &out)
	return out, err
}
