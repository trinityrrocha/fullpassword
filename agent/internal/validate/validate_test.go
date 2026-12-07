package validate

import (
	"bytes"
	"encoding/json"
	"testing"
)

func parse(t *testing.T, s string) map[string]any {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader([]byte(s)))
	dec.UseNumber()
	var m map[string]any
	if err := dec.Decode(&m); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestAcceptsAFullValidConfiguration(t *testing.T) {
	ok := `{"ping_interval":10,"ping_count":3,"heartbeat_interval":30,"cpu_pct":90,"enable_ping":true,"enable_services":false,
	"ping_targets":["1.1.1.1","example.com"],"gateways":["192.168.0.1"],"dns_targets":["google.com"],"https_targets":["https://www.google.com","https://1.1.1.1:443/x"],
	"services":["Spooler"],"interfaces":["Ethernet 2"],"maintenance_windows":[{"days":[0,6],"start":"22:00","end":"23:30"}],"working_hours":[]}`
	if err := Settings(parse(t, ok)); err != nil {
		t.Fatal(err)
	}
}

func TestRefusesWhatTheServerWouldRefuse(t *testing.T) {
	bad := map[string]string{
		"unknown key":        `{"run_script":"calc.exe"}`,
		"integer too small":  `{"heartbeat_interval":5}`,
		"integer too large":  `{"cpu_pct":101}`,
		"float":              `{"ping_interval":10.5}`,
		"string as number":   `{"ping_interval":"10"}`,
		"boolean wrong type": `{"enable_ping":"yes"}`,
		"http target":        `{"https_targets":["http://example.com"]}`,
		"other port":         `{"https_targets":["https://example.com:8443"]}`,
		"credentials in url": `{"https_targets":["https://user:pw@example.com"]}`,
		"fragment":           `{"https_targets":["https://example.com/#x"]}`,
		"repeated":           `{"ping_targets":["1.1.1.1","1.1.1.1"]}`,
		"too many targets":   `{"ping_targets":["a.com","b.com","c.com","d.com","e.com","f.com","g.com","h.com","i.com","j.com","k.com"]}`,
		"shell in host":      `{"ping_targets":["1.1.1.1; calc"]}`,
		"service with space": `{"services":["bad name"]}`,
		"bad time":           `{"maintenance_windows":[{"days":[1],"start":"25:00","end":"26:00"}]}`,
		"bad day":            `{"working_hours":[{"days":[7],"start":"08:00","end":"18:00"}]}`,
		"gateway not an ip":  `{"gateways":["router"]}`,
	}
	for name, in := range bad {
		if err := Settings(parse(t, in)); err == nil {
			t.Errorf("%s: must be refused: %s", name, in)
		}
	}
}
