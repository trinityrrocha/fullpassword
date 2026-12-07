// Package signing implements the request signature and the configuration-signature check of the Monitor protocol (docs/monitor-agents.md).
package signing

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	"github.com/trinityrrocha/fullpassword/agent/internal/canon"
)

// Message is the exact text an agent signs: version, METHOD, path with query, timestamp, nonce and the SHA-256 of the raw body.
func Message(method, path, timestamp, nonce string, body []byte) []byte {
	sum := sha256.Sum256(body)
	return []byte(strings.Join([]string{"v1", strings.ToUpper(method), path, timestamp, nonce, hex.EncodeToString(sum[:])}, "\n"))
}

// Sign returns the Base64 (standard) Ed25519 signature of the request message.
func Sign(priv ed25519.PrivateKey, method, path, timestamp, nonce string, body []byte) string {
	return base64.StdEncoding.EncodeToString(ed25519.Sign(priv, Message(method, path, timestamp, nonce, body)))
}

// Nonce is 16 random bytes in Base64url without padding (22 characters; the server accepts 16 to 64).
func Nonce() (string, error) {
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}

// ConfigMessage is what the SERVER signs when it hands a configuration over: bound to this agent and this revision.
func ConfigMessage(agentID string, revision int64, settings map[string]any) ([]byte, error) {
	body, err := canon.Marshal(settings)
	if err != nil {
		return nil, err
	}
	return []byte(fmt.Sprintf("fpcfg1\n%s\n%d\n%s", agentID, revision, body)), nil
}

// VerifyConfig checks the server signature with the installation key pinned at enrolment.
func VerifyConfig(pub ed25519.PublicKey, agentID string, revision int64, settings map[string]any, signatureB64 string) error {
	if len(pub) != ed25519.PublicKeySize {
		return errors.New("signing: pinned key missing")
	}
	sig, err := base64.StdEncoding.DecodeString(signatureB64)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return errors.New("signing: malformed configuration signature")
	}
	msg, err := ConfigMessage(agentID, revision, settings)
	if err != nil {
		return err
	}
	if !ed25519.Verify(pub, msg, sig) {
		return errors.New("signing: configuration signature does not match")
	}
	return nil
}

// ParsePublicKey decodes the Base64 of the 32 raw bytes the server publishes.
func ParsePublicKey(b64 string) (ed25519.PublicKey, error) {
	raw, err := base64.StdEncoding.DecodeString(b64)
	if err != nil || len(raw) != ed25519.PublicKeySize {
		return nil, errors.New("signing: invalid public key")
	}
	return ed25519.PublicKey(raw), nil
}

// Fingerprint is the SHA-256 (hex) of the raw public key, the same value the panel shows.
func Fingerprint(pub ed25519.PublicKey) string {
	sum := sha256.Sum256(pub)
	return hex.EncodeToString(sum[:])
}
