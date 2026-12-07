//go:build linux

package collect

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Linux support exists so the collectors and the whole telemetry path can be tested on any runner; the supported agent is the Windows one.
type system struct {
	mu          sync.Mutex
	idle, total uint64
	primed      bool
}

func NewSystem() Source { return &system{} }

func (s *system) CPU() (float64, error) {
	f, err := os.Open("/proc/stat")
	if err != nil {
		return 0, err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	if !sc.Scan() {
		return 0, fmt.Errorf("reading /proc/stat: empty")
	}
	fields := strings.Fields(sc.Text())
	if len(fields) < 5 || fields[0] != "cpu" {
		return 0, fmt.Errorf("unexpected /proc/stat")
	}
	var total, idle uint64
	for i, v := range fields[1:] {
		n, err := strconv.ParseUint(v, 10, 64)
		if err != nil {
			return 0, err
		}
		total += n
		if i == 3 || i == 4 { // idle + iowait
			idle += n
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	pi, pt, primed := s.idle, s.total, s.primed
	s.idle, s.total, s.primed = idle, total, true
	if !primed {
		return 0, ErrWarmup
	}
	if total <= pt {
		return 0, nil
	}
	pct := 100 * (1 - float64(idle-pi)/float64(total-pt))
	return clampPct(pct), nil
}

func (s *system) Memory() (Memory, error) {
	f, err := os.Open("/proc/meminfo")
	if err != nil {
		return Memory{}, err
	}
	defer f.Close()
	var total, avail uint64
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		parts := strings.Fields(sc.Text())
		if len(parts) < 2 {
			continue
		}
		kb, _ := strconv.ParseUint(parts[1], 10, 64)
		switch parts[0] {
		case "MemTotal:":
			total = kb << 10
		case "MemAvailable:":
			avail = kb << 10
		}
	}
	if total == 0 {
		return Memory{}, fmt.Errorf("no MemTotal in /proc/meminfo")
	}
	return Memory{UsedPct: clampPct(100 * (1 - float64(avail)/float64(total))), Total: total, Free: avail}, nil
}

func (s *system) Disks() ([]Disk, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs("/", &st); err != nil {
		return nil, err
	}
	total, free := st.Blocks*uint64(st.Bsize), st.Bavail*uint64(st.Bsize)
	if total == 0 {
		return nil, fmt.Errorf("empty filesystem")
	}
	return []Disk{{Target: "/", UsedPct: clampPct(100 * (1 - float64(free)/float64(total))), Total: total, Free: free}}, nil
}

func (s *system) Ping(context.Context, string, int, time.Duration) (PingResult, error) {
	return PingResult{}, ErrUnsupported
}

func clampPct(v float64) float64 {
	if v < 0 {
		return 0
	}
	if v > 100 {
		return 100
	}
	return v
}
