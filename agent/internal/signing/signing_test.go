package signing

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
)

const (
	serverKey = "p8apgR9EywM5DhSib01crDE7U14yM1VhyoXyitTQ57o="
	serverSig = "Bxnry8JtlEELIHvs9q0kLpO/ZDvzZ7o2Ve9rMarf8+ZvS2PunDWsylZr+0TnZu8NKMj2O3e5y9Tln1LyrqWdDQ=="
	agentID   = "11111111-1111-1111-1111-111111111111"
	settings  = `{"ping_targets":["1.1.1.1","8.8.8.8"],"heartbeat_interval":30,"enable_ping":true,"maintenance_windows":[{"days":[1,2],"start":"08:00","end":"18:00"}],"b":{"z":1,"a":"x\"y\\z\né"}}`
)

func decoded(t *testing.T) map[string]any {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader([]byte(settings)))
	dec.UseNumber()
	var m map[string]any
	if err := dec.Decode(&m); err != nil {
		t.Fatal(err)
	}
	return m
}

// serverSig was produced by the Node server for this exact agent, revision and settings.
func TestVerifiesASignatureMadeByTheServer(t *testing.T) {
	pub, err := ParsePublicKey(serverKey)
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyConfig(pub, agentID, 3, decoded(t), serverSig); err != nil {
		t.Fatalf("server signature must verify: %v", err)
	}
}

func TestSignatureIsBoundToAgentRevisionAndValues(t *testing.T) {
	pub, _ := ParsePublicKey(serverKey)
	if VerifyConfig(pub, "22222222-2222-2222-2222-222222222222", 3, decoded(t), serverSig) == nil {
		t.Fatal("another agent must not accept it")
	}
	if VerifyConfig(pub, agentID, 4, decoded(t), serverSig) == nil {
		t.Fatal("another revision must not accept it")
	}
	m := decoded(t)
	m["heartbeat_interval"] = json.Number("31")
	if VerifyConfig(pub, agentID, 3, m, serverSig) == nil {
		t.Fatal("changed values must not verify")
	}
	if VerifyConfig(pub, agentID, 3, decoded(t), "AAAA") == nil {
		t.Fatal("garbage signature must not verify")
	}
}

func TestRequestMessageAndSignature(t *testing.T) {
	msg := string(Message("post", "/api/monitor/agent/heartbeat", "1700000000", "nonce-nonce-nonce1", []byte(`{"a":1}`)))
	parts := strings.Split(msg, "\n")
	if len(parts) != 6 || parts[0] != "v1" || parts[1] != "POST" || parts[2] != "/api/monitor/agent/heartbeat" || len(parts[5]) != 64 {
		t.Fatalf("unexpected message %q", msg)
	}
	pub, priv, _ := ed25519.GenerateKey(nil)
	sig, _ := base64.StdEncoding.DecodeString(Sign(priv, "POST", "/p", "1700000000", "n", nil))
	if !ed25519.Verify(pub, Message("POST", "/p", "1700000000", "n", nil), sig) || len(sig) != 64 {
		t.Fatal("request signature must verify")
	}
}

func TestNonceShapeAcceptedByServer(t *testing.T) {
	n, err := Nonce()
	if err != nil || len(n) < 16 || len(n) > 64 || strings.ContainsAny(n, "+/=") {
		t.Fatalf("bad nonce %q %v", n, err)
	}
	if n2, _ := Nonce(); n2 == n {
		t.Fatal("nonces must differ")
	}
}
