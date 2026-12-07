// Package validate re-checks a configuration with the same bounds the server uses (backend/src/services/monitorProfiles.js).
// The agent never trusts a signed configuration blindly: unknown keys and out-of-range values are refused.
package validate

import (
	"encoding/json"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"sort"
	"strings"
)

type bounds struct{ min, max int64 }

var integers = map[string]bounds{
	"ping_interval": {5, 3600}, "ping_count": {1, 10}, "ping_timeout_ms": {200, 10000},
	"dns_interval": {10, 3600}, "https_interval": {10, 3600},
	"cpu_interval": {10, 3600}, "memory_interval": {10, 3600}, "disk_interval": {30, 86400},
	"interfaces_interval": {10, 3600}, "services_interval": {30, 3600},
	"heartbeat_interval": {10, 600}, "telemetry_interval": {10, 3600}, "public_ip_interval": {60, 86400},
	"alert_failures": {1, 20}, "recovery_successes": {1, 20},
	"loss_pct": {0, 100}, "latency_ms": {1, 10000}, "jitter_ms": {1, 5000},
	"cpu_pct": {1, 100}, "memory_pct": {1, 100}, "disk_pct": {1, 100},
}

var booleans = map[string]bool{
	"enable_ping": true, "enable_dns": true, "enable_https": true, "enable_cpu": true, "enable_memory": true,
	"enable_disk": true, "enable_interfaces": true, "enable_services": true, "enable_public_ip": true,
}

var (
	hostLabel   = regexp.MustCompile(`^(?i:[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.(?i:[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?))*$`)
	ipv4        = regexp.MustCompile(`^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$`)
	ipv6        = regexp.MustCompile(`^[0-9a-fA-F:]{2,39}$`)
	serviceName = regexp.MustCompile(`^[A-Za-z0-9_.@-]{1,64}$`)
	ifaceName   = regexp.MustCompile(`^[A-Za-z0-9_.:@ -]{1,64}$`)
	clock       = regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`)
)

func isHost(s string) bool     { return len(s) >= 1 && len(s) <= 253 && hostLabel.MatchString(s) }
func isIPv4(s string) bool     { return ipv4.MatchString(s) }
func isIPv6(s string) bool     { return strings.Contains(s, ":") && ipv6.MatchString(s) }
func isHostOrIP(s string) bool { return isHost(s) || isIPv4(s) || isIPv6(s) }

func isHTTPSTarget(s string) bool {
	if len(s) > 300 {
		return false
	}
	u, err := url.Parse(s)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Fragment != "" || strings.Contains(s, "#") {
		return false
	}
	host := strings.Trim(u.Hostname(), "[]")
	if !isHostOrIP(host) {
		return false
	}
	return u.Port() == "" || u.Port() == "443"
}

func listOf(value any, max int, label string, ok func(string) bool) ([]any, error) {
	items, isList := value.([]any)
	if !isList || len(items) > max {
		return nil, fmt.Errorf("%s: invalid list", label)
	}
	seen := map[string]bool{}
	for _, item := range items {
		s, isString := item.(string)
		if !isString || !ok(s) {
			return nil, fmt.Errorf("%s: invalid value", label)
		}
		if seen[s] {
			return nil, fmt.Errorf("%s: repeated value", label)
		}
		seen[s] = true
	}
	return items, nil
}

func windowsOf(value any, label string) error {
	items, isList := value.([]any)
	if !isList || len(items) > 10 {
		return fmt.Errorf("%s: at most 10 windows", label)
	}
	for _, item := range items {
		w, isMap := item.(map[string]any)
		if !isMap {
			return fmt.Errorf("%s: invalid window", label)
		}
		days, isList := w["days"].([]any)
		if !isList || len(days) == 0 || len(days) > 7 {
			return fmt.Errorf("%s: invalid days", label)
		}
		seen := map[int64]bool{}
		for _, d := range days {
			n, isNumber := d.(json.Number)
			v, err := n.Int64()
			if !isNumber || err != nil || v < 0 || v > 6 || seen[v] {
				return fmt.Errorf("%s: invalid days", label)
			}
			seen[v] = true
		}
		start, okStart := w["start"].(string)
		end, okEnd := w["end"].(string)
		if !okStart || !okEnd || !clock.MatchString(start) || !clock.MatchString(end) {
			return fmt.Errorf("%s: invalid time", label)
		}
	}
	return nil
}

// Settings validates a (partial) settings object decoded with UseNumber. It returns nil when every key and value is acceptable.
func Settings(in map[string]any) error {
	keys := make([]string, 0, len(in))
	for k := range in {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, key := range keys {
		value := in[key]
		var err error
		if b, isInt := integers[key]; isInt {
			n, isNumber := value.(json.Number)
			v, convErr := n.Int64()
			if !isNumber || convErr != nil || v < b.min || v > b.max {
				return fmt.Errorf("%s: integer between %d and %d required", key, b.min, b.max)
			}
		} else if booleans[key] {
			if _, isBool := value.(bool); !isBool {
				return fmt.Errorf("%s: boolean required", key)
			}
		} else {
			switch key {
			case "ping_targets":
				_, err = listOf(value, 10, key, isHostOrIP)
			case "gateways":
				_, err = listOf(value, 10, key, func(s string) bool { return isIPv4(s) || isIPv6(s) })
			case "dns_targets":
				_, err = listOf(value, 10, key, isHost)
			case "https_targets":
				_, err = listOf(value, 10, key, isHTTPSTarget)
			case "services":
				_, err = listOf(value, 30, key, serviceName.MatchString)
			case "interfaces":
				_, err = listOf(value, 20, key, ifaceName.MatchString)
			case "maintenance_windows", "working_hours":
				err = windowsOf(value, key)
			default:
				return fmt.Errorf("unknown parameter %.40q", key)
			}
			if err != nil {
				return err
			}
		}
	}
	return nil
}

// LooksLikeIP reports whether s parses as an IP address (used for the reported local addresses).
func LooksLikeIP(s string) bool { return net.ParseIP(s) != nil }
