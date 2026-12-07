package canon

import (
	"bytes"
	"encoding/json"
	"testing"
)

func decode(t *testing.T, s string) any {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader([]byte(s)))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

// The expected text was produced by the server's own canonicalJson (backend/src/services/monitorAgentCrypto.js).
func TestMatchesServerCanonicalJSON(t *testing.T) {
	in := `{"ping_targets":["1.1.1.1","8.8.8.8"],"heartbeat_interval":30,"enable_ping":true,"maintenance_windows":[{"days":[1,2],"start":"08:00","end":"18:00"}],"b":{"z":1,"a":"x\"y\\z\né"}}`
	want := `{"b":{"a":"x\"y\\z\né","z":1},"enable_ping":true,"heartbeat_interval":30,"maintenance_windows":[{"days":[1,2],"end":"18:00","start":"08:00"}],"ping_targets":["1.1.1.1","8.8.8.8"]}`
	got, err := Marshal(decode(t, in))
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
}

func TestEscapesControlCharactersLikeJavaScript(t *testing.T) {
	got, err := Marshal("a\u0001b\u001f\tc")
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != `"a\u0001b\u001f\tc"` {
		t.Fatalf("got %s", got)
	}
}

func TestRejectsInvalidUTF8AndUnknownTypes(t *testing.T) {
	if _, err := Marshal("\xff"); err == nil {
		t.Fatal("invalid UTF-8 must be refused")
	}
	if _, err := Marshal(3.5); err == nil {
		t.Fatal("float64 is not part of the decoded form")
	}
}
