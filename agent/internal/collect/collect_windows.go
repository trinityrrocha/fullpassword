//go:build windows

package collect

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Only language-neutral system calls: no ping.exe, no wmic, no PowerShell, no performance-counter paths (those are translated).
var (
	kernel32            = windows.NewLazySystemDLL("kernel32.dll")
	procGetSystemTimes  = kernel32.NewProc("GetSystemTimes")
	procGlobalMemStatus = kernel32.NewProc("GlobalMemoryStatusEx")
	iphlpapi            = windows.NewLazySystemDLL("iphlpapi.dll")
	procIcmpCreateFile  = iphlpapi.NewProc("IcmpCreateFile")
	procIcmpCloseHandle = iphlpapi.NewProc("IcmpCloseHandle")
	procIcmpSendEcho    = iphlpapi.NewProc("IcmpSendEcho")
)

type system struct {
	mu                 sync.Mutex
	idle, kernel, user uint64
	primed             bool
}

func NewSystem() Source { return &system{} }

func ft(f windows.Filetime) uint64 { return uint64(f.HighDateTime)<<32 | uint64(f.LowDateTime) }

func (s *system) CPU() (float64, error) {
	var idle, kernel, user windows.Filetime
	r, _, err := procGetSystemTimes.Call(uintptr(unsafe.Pointer(&idle)), uintptr(unsafe.Pointer(&kernel)), uintptr(unsafe.Pointer(&user)))
	if r == 0 {
		return 0, fmt.Errorf("GetSystemTimes: %w", err)
	}
	i, k, u := ft(idle), ft(kernel), ft(user)
	s.mu.Lock()
	defer s.mu.Unlock()
	pi, pk, pu, primed := s.idle, s.kernel, s.user, s.primed
	s.idle, s.kernel, s.user, s.primed = i, k, u, true
	if !primed {
		return 0, ErrWarmup
	}
	total := (k - pk) + (u - pu) // the kernel time already includes the idle time
	if total == 0 {
		return 0, nil
	}
	return clampPct(100 * (1 - float64(i-pi)/float64(total))), nil
}

type memoryStatusEx struct {
	Length               uint32
	MemoryLoad           uint32
	TotalPhys            uint64
	AvailPhys            uint64
	TotalPageFile        uint64
	AvailPageFile        uint64
	TotalVirtual         uint64
	AvailVirtual         uint64
	AvailExtendedVirtual uint64
}

func (s *system) Memory() (Memory, error) {
	m := memoryStatusEx{Length: uint32(unsafe.Sizeof(memoryStatusEx{}))}
	r, _, err := procGlobalMemStatus.Call(uintptr(unsafe.Pointer(&m)))
	if r == 0 {
		return Memory{}, fmt.Errorf("GlobalMemoryStatusEx: %w", err)
	}
	if m.TotalPhys == 0 {
		return Memory{}, errors.New("GlobalMemoryStatusEx reported no memory")
	}
	return Memory{UsedPct: clampPct(100 * (1 - float64(m.AvailPhys)/float64(m.TotalPhys))), Total: m.TotalPhys, Free: m.AvailPhys}, nil
}

// Disks lists the fixed volumes (letters A-Z, at most 8).
func (s *system) Disks() ([]Disk, error) {
	mask, err := windows.GetLogicalDrives()
	if err != nil {
		return nil, fmt.Errorf("GetLogicalDrives: %w", err)
	}
	var out []Disk
	for i := 0; i < 26 && len(out) < 8; i++ {
		if mask&(1<<uint(i)) == 0 {
			continue
		}
		root := string(rune('A'+i)) + `:\`
		p, err := windows.UTF16PtrFromString(root)
		if err != nil || windows.GetDriveType(p) != windows.DRIVE_FIXED {
			continue
		}
		var avail, total, free uint64
		if err := windows.GetDiskFreeSpaceEx(p, &avail, &total, &free); err != nil || total == 0 {
			continue
		}
		out = append(out, Disk{Target: root[:2], UsedPct: clampPct(100 * (1 - float64(free)/float64(total))), Total: total, Free: free})
	}
	return out, nil
}

// Ping uses IcmpSendEcho: it works for a normal service account (raw ICMP sockets would need administrator rights).
// IPv4 only; a name is resolved here. The round trip has millisecond resolution.
func (s *system) Ping(ctx context.Context, target string, count int, timeout time.Duration) (PingResult, error) {
	ip := net.ParseIP(target)
	if ip == nil {
		addrs, err := net.DefaultResolver.LookupIPAddr(ctx, target)
		if err != nil {
			return PingResult{Sent: count}, nil // the name does not resolve: every echo is lost
		}
		for _, a := range addrs {
			if a.IP.To4() != nil {
				ip = a.IP
				break
			}
		}
	}
	ip4 := ip.To4()
	if ip4 == nil {
		return PingResult{}, ErrUnsupported // IPv6-only target
	}
	h, _, err := procIcmpCreateFile.Call()
	if h == 0 || h == uintptr(syscall.InvalidHandle) {
		return PingResult{}, fmt.Errorf("IcmpCreateFile: %w", err)
	}
	defer procIcmpCloseHandle.Call(h)
	dest := binary.LittleEndian.Uint32(ip4) // in_addr as laid out in memory
	payload := []byte("fpagent-echo-0123456789abcdef")
	reply := make([]byte, 512)
	res := PingResult{Sent: count}
	for i := 0; i < count; i++ {
		if ctx.Err() != nil {
			break
		}
		n, _, _ := procIcmpSendEcho.Call(h, uintptr(dest), uintptr(unsafe.Pointer(&payload[0])), uintptr(len(payload)), 0,
			uintptr(unsafe.Pointer(&reply[0])), uintptr(len(reply)), uintptr(timeout.Milliseconds()))
		// ICMP_ECHO_REPLY: Address (0), Status (4), RoundTripTime (8): the same offsets on 32 and 64 bits.
		if n > 0 && binary.LittleEndian.Uint32(reply[4:8]) == 0 {
			res.RTTs = append(res.RTTs, float64(binary.LittleEndian.Uint32(reply[8:12])))
		}
		if i < count-1 {
			time.Sleep(200 * time.Millisecond)
		}
	}
	return res, nil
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
