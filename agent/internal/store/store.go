// Package store keeps the agent's identity, settings and runtime state in one directory.
// Writes are atomic (temp file + fsync + rename) and the private key is protected by the platform (DPAPI on Windows).
package store

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// Protector wraps secrets at rest. The Windows build uses DPAPI (machine scope); other builds only restrict the file mode.
type Protector interface {
	Protect(plain []byte) ([]byte, error)
	Unprotect(sealed []byte) ([]byte, error)
}

// Config is what the installer/operator provides: where the server is, and a one-use invite (removed after the first enrolment).
type Config struct {
	ServerURL string `json:"server_url"`
	Invite    string `json:"invite,omitempty"`
}

// Identity is permanent. The private key is stored sealed; the server's installation key is pinned at first contact.
type Identity struct {
	AgentID          string `json:"agent_id,omitempty"`
	PublicKey        string `json:"public_key"`
	PrivateKeySealed string `json:"private_key_sealed"`
	InstanceID       string `json:"instance_id"`
	InstanceKey      string `json:"instance_public_key"`
}

// SignedConfig is the last configuration that passed signature and validation.
type SignedConfig struct {
	Revision  int64          `json:"revision"`
	Settings  map[string]any `json:"settings"`
	Signature string         `json:"signature"`
}

// State changes on every heartbeat.
type State struct {
	Seq           int64         `json:"seq"`
	ServerState   string        `json:"server_state,omitempty"`
	Revoked       bool          `json:"revoked,omitempty"`
	Applied       *SignedConfig `json:"applied,omitempty"`
	ApplyState    string        `json:"apply_state,omitempty"`
	ApplyError    string        `json:"apply_error,omitempty"`
	LastHeartbeat string        `json:"last_heartbeat,omitempty"`
	// EnrollError is the server's definitive refusal of the enrolment (invalid, expired or used invite, or a closed window). Cleared on success.
	EnrollError string `json:"enroll_error,omitempty"`
}

type Store struct {
	Dir  string
	Prot Protector
}

func New(dir string, prot Protector) (*Store, error) {
	if dir == "" {
		return nil, errors.New("store: state directory is required")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	return &Store{Dir: dir, Prot: prot}, nil
}

func (s *Store) path(name string) string { return filepath.Join(s.Dir, name) }

func (s *Store) read(name string, v any) error {
	data, err := os.ReadFile(s.path(name))
	if err != nil {
		return err
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	return dec.Decode(v)
}

func (s *Store) write(name string, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(s.Dir, name+".*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := func() { _ = tmp.Close(); _ = os.Remove(tmpName) }
	if _, err := tmp.Write(data); err != nil {
		cleanup()
		return err
	}
	if err := tmp.Sync(); err != nil {
		cleanup()
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	if err := os.Chmod(tmpName, 0o600); err != nil && !errors.Is(err, fs.ErrPermission) {
		_ = os.Remove(tmpName)
		return err
	}
	if err := os.Rename(tmpName, s.path(name)); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	return nil
}

// ValidServerURL accepts an origin only: https (http only when allowHTTPLoopback and the host is loopback), no path, user or query.
func ValidServerURL(raw string, allowHTTPLoopback bool) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return nil, errors.New("invalid server address")
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return nil, errors.New("the server address must be only the site, e.g. https://monitor.example.com")
	}
	switch u.Scheme {
	case "https":
	case "http":
		host := u.Hostname()
		if !allowHTTPLoopback || (host != "127.0.0.1" && host != "localhost" && host != "::1") {
			return nil, errors.New("http is only accepted for loopback tests; use https")
		}
	default:
		return nil, errors.New("the server address must start with https://")
	}
	return &url.URL{Scheme: u.Scheme, Host: u.Host}, nil
}

func (s *Store) LoadConfig() (Config, error) {
	var c Config
	err := s.read("config.json", &c)
	return c, err
}
func (s *Store) SaveConfig(c Config) error { return s.write("config.json", c) }

func (s *Store) LoadIdentity() (Identity, error) {
	var id Identity
	err := s.read("identity.json", &id)
	return id, err
}
func (s *Store) SaveIdentity(id Identity) error { return s.write("identity.json", id) }

func (s *Store) LoadState() (State, error) {
	var st State
	err := s.read("state.json", &st)
	if errors.Is(err, fs.ErrNotExist) {
		return State{}, nil
	}
	return st, err
}
func (s *Store) SaveState(st State) error { return s.write("state.json", st) }

// NewKey generates the Ed25519 identity key and seals the private part. It does not touch the disk.
func (s *Store) NewKey() (Identity, ed25519.PrivateKey, error) {
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		return Identity{}, nil, err
	}
	sealed, err := s.Prot.Protect(priv.Seed())
	if err != nil {
		return Identity{}, nil, fmt.Errorf("protecting the private key: %w", err)
	}
	return Identity{PublicKey: base64.StdEncoding.EncodeToString(pub), PrivateKeySealed: base64.StdEncoding.EncodeToString(sealed)}, priv, nil
}

// PrivateKey opens the sealed private key.
func (s *Store) PrivateKey(id Identity) (ed25519.PrivateKey, error) {
	sealed, err := base64.StdEncoding.DecodeString(id.PrivateKeySealed)
	if err != nil {
		return nil, err
	}
	seed, err := s.Prot.Unprotect(sealed)
	if err != nil {
		return nil, fmt.Errorf("opening the private key: %w", err)
	}
	if len(seed) != ed25519.SeedSize {
		return nil, errors.New("stored private key is damaged")
	}
	return ed25519.NewKeyFromSeed(seed), nil
}
