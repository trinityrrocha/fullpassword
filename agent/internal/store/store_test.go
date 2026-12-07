package store

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
)

func TestKeyRoundTripAndAtomicState(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "state")
	s, err := New(dir, DefaultProtector())
	if err != nil {
		t.Fatal(err)
	}
	id, priv, err := s.NewKey()
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SaveIdentity(id); err != nil {
		t.Fatal(err)
	}
	loaded, err := s.LoadIdentity()
	if err != nil {
		t.Fatal(err)
	}
	again, err := s.PrivateKey(loaded)
	if err != nil || !priv.Equal(again) {
		t.Fatalf("the private key must survive a save and load: %v", err)
	}
	if st, err := s.LoadState(); err != nil || st.Seq != 0 {
		t.Fatalf("missing state is an empty state: %v %v", st, err)
	}
	if err := s.SaveState(State{Seq: 7, ServerState: "approved"}); err != nil {
		t.Fatal(err)
	}
	if st, _ := s.LoadState(); st.Seq != 7 {
		t.Fatal("state not persisted")
	}
	leftovers, _ := filepath.Glob(filepath.Join(dir, "*.tmp"))
	if len(leftovers) != 0 {
		t.Fatalf("temp files left behind: %v", leftovers)
	}
	if _, err := os.ReadFile(filepath.Join(dir, "identity.json")); err != nil {
		t.Fatal(err)
	}
}

func TestMissingFilesReportNotExist(t *testing.T) {
	s, _ := New(t.TempDir(), DefaultProtector())
	if _, err := s.LoadIdentity(); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("got %v", err)
	}
	if _, err := s.LoadConfig(); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("got %v", err)
	}
}

func TestServerURLRules(t *testing.T) {
	for _, ok := range []string{"https://monitor.example.com", "https://monitor.example.com/", "https://10.0.0.5:8443"} {
		if _, err := ValidServerURL(ok, false); err != nil {
			t.Errorf("%s should be accepted: %v", ok, err)
		}
	}
	for _, bad := range []string{"http://monitor.example.com", "ftp://x", "monitor.example.com", "https://u:p@x.com", "https://x.com/api", "https://x.com?a=1", "http://127.0.0.1:3000"} {
		if _, err := ValidServerURL(bad, false); err == nil {
			t.Errorf("%s must be refused", bad)
		}
	}
	if _, err := ValidServerURL("http://127.0.0.1:3000", true); err != nil {
		t.Errorf("loopback http is allowed for tests: %v", err)
	}
	if _, err := ValidServerURL("http://example.com", true); err == nil {
		t.Error("http is never accepted for a remote host")
	}
}
