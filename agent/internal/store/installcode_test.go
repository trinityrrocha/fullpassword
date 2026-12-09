package store

import "testing"

func TestParseInstallCode(t *testing.T) {
	good := map[string][2]string{
		"pw.example.com/ABCD-EFGH-JKMN":         {"https://pw.example.com", "ABCD-EFGH-JKMN"},
		"https://pw.example.com/abcd-efgh-jkmn": {"https://pw.example.com", "ABCD-EFGH-JKMN"},
		"  pw.example.com:8443/abcdefghjkmn \n": {"https://pw.example.com:8443", "ABCD-EFGH-JKMN"},
		"pw.example.com/ABCD EFGH JKMN":         {"https://pw.example.com", "ABCD-EFGH-JKMN"},
		"pw.example.com/4R7H-B2NV-67DV":         {"https://pw.example.com", "4R7H-B2NV-67DV"},
		"pw.example.com/OOOO-IIII-LLLL":         {"https://pw.example.com", "0000-1111-1111"}, // O is 0; I and L are 1
		"10.0.0.5/ABCD-EFGH-JKMN":               {"https://10.0.0.5", "ABCD-EFGH-JKMN"},
	}
	for in, want := range good {
		server, code, err := ParseInstallCode(in, false)
		if err != nil || server != want[0] || code != want[1] {
			t.Errorf("%q: got (%q, %q, %v), want %v", in, server, code, err, want)
		}
	}
	for _, bad := range []string{
		"", "ABCD-EFGH-JKMN", "pw.example.com/", "/ABCD-EFGH-JKMN", "pw.example.com/ABCD-EFGH", "pw.example.com/ABCD-EFGH-JKMN-PQRS",
		"pw.example.com/ABCD-EFGH-JKMU",        // U is not in the alphabet
		"http://pw.example.com/ABCD-EFGH-JKMN", // http only for loopback tests
		"pw.example.com/x/ABCD-EFGH-JKMN",      // the server part is only the site
		"user@pw.example.com/ABCD-EFGH-JKMN",   // no credentials
		"pw.example.com?x=1/ABCD-EFGH-JKMN",
	} {
		if _, _, err := ParseInstallCode(bad, false); err == nil {
			t.Errorf("%q should be refused", bad)
		}
	}
	if s, c, err := ParseInstallCode("http://127.0.0.1:3000/ABCD-EFGH-JKMN", true); err != nil || s != "http://127.0.0.1:3000" || c != "ABCD-EFGH-JKMN" {
		t.Errorf("loopback http for tests: %q %q %v", s, c, err)
	}
	if _, _, err := ParseInstallCode("http://example.com/ABCD-EFGH-JKMN", true); err == nil {
		t.Error("http is refused for anything but loopback, even in test mode")
	}
}
