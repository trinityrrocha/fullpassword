// Command fakeserver is a throwaway FullPassword server used ONLY by the MSI self-test (.github/workflows/agent-packaging.yml).
// It answers the three calls an agent makes while installing with a code, over HTTPS with a certificate it generates (written to -cert so the
// test can trust it), and either accepts or refuses the enrolment. The invite it receives is written to -invite-out, so the test can prove that
// the code typed in the installer reaches the server in its normalised form. Nothing here is shipped to users.
package main

import (
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"flag"
	"log"
	"math/big"
	"net"
	"net/http"
	"os"
	"time"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8443", "listen address")
	mode := flag.String("mode", "refuse", "refuse | accept")
	certOut := flag.String("cert", "", "where to write the PEM certificate the test must trust")
	inviteOut := flag.String("invite-out", "", "where to write the invite received at /enroll")
	flag.Parse()

	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		log.Fatal(err)
	}
	tpl := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()), Subject: pkix.Name{CommonName: "fullpassword-selftest"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, BasicConstraintsValid: true, IsCA: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		log.Fatal(err)
	}
	if err := os.WriteFile(*certOut, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o644); err != nil {
		log.Fatal(err)
	}
	pub, _, _ := ed25519.GenerateKey(rand.Reader)
	inst := map[string]any{"api_version": 1, "instance_id": "selftest-instance", "public_key": base64.StdEncoding.EncodeToString(pub)}

	mux := http.NewServeMux()
	reply := func(w http.ResponseWriter, status int, v any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(v)
	}
	mux.HandleFunc("/api/monitor/agent/instance", func(w http.ResponseWriter, r *http.Request) { reply(w, 200, inst) })
	mux.HandleFunc("/api/monitor/agent/enroll", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Invite string `json:"invite"`
		}
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in)
		if *inviteOut != "" {
			_ = os.WriteFile(*inviteOut, []byte(in.Invite), 0o644)
		}
		if *mode == "refuse" {
			reply(w, 403, map[string]any{"code": "invite_invalid", "message": "código inválido, expirado ou já usado"})
			return
		}
		reply(w, 200, map[string]any{"agent_id": "agent-selftest", "state": "pending", "instance": inst})
	})
	mux.HandleFunc("/api/monitor/agent/", func(w http.ResponseWriter, r *http.Request) {
		reply(w, 200, map[string]any{"state": "pending", "server_time": time.Now().UTC().Format(time.RFC3339), "duplicate": false})
	})
	srv := &http.Server{
		Addr: *addr, Handler: mux, ReadHeaderTimeout: 10 * time.Second,
		TLSConfig: &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}},
	}
	log.Fatal(srv.ListenAndServeTLS("", ""))
}
