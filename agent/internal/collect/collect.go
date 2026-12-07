// Package collect reads the machine's vital signs. It never starts another program (no ping.exe, no wmic, no PowerShell):
// those print in the system language and run with the privileges of the service. Only direct system calls are used.
package collect

import (
	"context"
	"errors"
	"fmt"
	"time"
)

var (
	// ErrUnsupported: this collector does not exist on this system. It is skipped, never fatal.
	ErrUnsupported = errors.New("collector not supported on this system")
	// ErrWarmup: CPU use needs two readings; the first only primes the counter.
	ErrWarmup = errors.New("collector needs a previous reading")
)

type Memory struct {
	UsedPct float64
	Total   uint64
	Free    uint64
}

type Disk struct {
	Target  string // "C:" or a mount point
	UsedPct float64
	Total   uint64
	Free    uint64
}

// PingResult is one burst: how many echoes were sent, and the round trip (ms) of each one that came back.
type PingResult struct {
	Sent int
	RTTs []float64
}

type Source interface {
	CPU() (usedPct float64, err error)
	Memory() (Memory, error)
	Disks() ([]Disk, error)
	Ping(ctx context.Context, target string, count int, timeout time.Duration) (PingResult, error)
}

// Check is one line of the self test.
type Check struct {
	Name    string
	OK      bool
	Skipped bool // the collector does not exist on this system: not a failure
	Detail  string
}

// SelfTest reads every collector once. It runs at service start (so the log says what works under the service account)
// and as `fpagent selftest`.
func SelfTest(ctx context.Context, src Source) []Check {
	var out []Check
	add := func(name string, err error, detail string) {
		switch {
		case err == nil:
			out = append(out, Check{Name: name, OK: true, Detail: detail})
		case errors.Is(err, ErrUnsupported):
			out = append(out, Check{Name: name, Skipped: true, Detail: "not supported on this system"})
		default:
			out = append(out, Check{Name: name, Detail: err.Error()})
		}
	}
	if _, err := src.CPU(); err != nil && !errors.Is(err, ErrWarmup) {
		add("cpu", err, "")
	} else {
		time.Sleep(300 * time.Millisecond)
		pct, err := src.CPU()
		add("cpu", err, fmt.Sprintf("%.1f%%", pct))
	}
	m, err := src.Memory()
	add("memory", err, fmt.Sprintf("%.1f%% of %d MiB", m.UsedPct, m.Total>>20))
	disks, err := src.Disks()
	detail := ""
	for _, d := range disks {
		detail += fmt.Sprintf("%s %.1f%% ", d.Target, d.UsedPct)
	}
	if err == nil && len(disks) == 0 {
		err = errors.New("no fixed volume found")
	}
	add("disk", err, detail)
	pr, err := src.Ping(ctx, "127.0.0.1", 1, 1500*time.Millisecond)
	if err == nil && len(pr.RTTs) == 0 {
		err = errors.New("no reply from the loopback address")
	}
	add("ping", err, fmt.Sprintf("loopback %d/%d", len(pr.RTTs), pr.Sent))
	return out
}
