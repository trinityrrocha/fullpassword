//go:build windows

package main

import (
	"strings"
	"testing"
)

// Account names are localized ("Administradores"); only SIDs work on every Windows.
func TestACLUsesSIDsNotNames(t *testing.T) {
	args := aclArgs(`C:\x`)
	joined := strings.Join(args, " ")
	for _, name := range []string{"Administrators", "SYSTEM:", "LOCAL SERVICE"} {
		if strings.Contains(joined, name) {
			t.Fatalf("the ACL must not use the localized name %q: %v", name, args)
		}
	}
	for _, sid := range []string{"*S-1-5-18:", "*S-1-5-32-544:", "*S-1-5-19:"} {
		if !strings.Contains(joined, sid) {
			t.Fatalf("missing %s in %v", sid, args)
		}
	}
}
