package telemetry

import "encoding/json"

// Settings is what the applied configuration says about collection. Values outside the bounds fall back to the safe default:
// the configuration was already verified (signature and ranges), this is the last line of defence.
type Settings struct {
	Ping         bool
	PingInterval int // seconds
	PingCount    int
	PingTimeout  int // ms
	PingTargets  []string
	CPU          bool
	CPUInterval  int
	Memory       bool
	MemInterval  int
	Disk         bool
	DiskInterval int
	Window       int // telemetry_interval, seconds
}

func intOf(m map[string]any, key string, def, lo, hi int) int {
	switch v := m[key].(type) {
	case json.Number:
		if n, err := v.Int64(); err == nil && int(n) >= lo && int(n) <= hi {
			return int(n)
		}
	case float64:
		if int(v) >= lo && int(v) <= hi && v == float64(int(v)) {
			return int(v)
		}
	case int:
		if v >= lo && v <= hi {
			return v
		}
	}
	return def
}

func boolOf(m map[string]any, key string, def bool) bool {
	if v, ok := m[key].(bool); ok {
		return v
	}
	return def
}

func SettingsFrom(m map[string]any) Settings {
	s := Settings{
		Ping: boolOf(m, "enable_ping", true), PingInterval: intOf(m, "ping_interval", 10, 5, 3600), PingCount: intOf(m, "ping_count", 3, 1, 10), PingTimeout: intOf(m, "ping_timeout_ms", 2000, 200, 10000),
		CPU: boolOf(m, "enable_cpu", true), CPUInterval: intOf(m, "cpu_interval", 60, 10, 3600),
		Memory: boolOf(m, "enable_memory", true), MemInterval: intOf(m, "memory_interval", 60, 10, 3600),
		Disk: boolOf(m, "enable_disk", true), DiskInterval: intOf(m, "disk_interval", 300, 30, 86400),
		Window: intOf(m, "telemetry_interval", 60, 10, 3600),
	}
	if list, ok := m["ping_targets"].([]any); ok {
		for _, item := range list {
			if t, ok := item.(string); ok && t != "" && len(s.PingTargets) < 10 {
				s.PingTargets = append(s.PingTargets, t)
			}
		}
	} else {
		s.PingTargets = []string{"1.1.1.1", "8.8.8.8"}
	}
	return s
}
