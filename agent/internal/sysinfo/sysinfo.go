// Package sysinfo reports what the heartbeat carries about the machine: hostname, system version and local addresses.
package sysinfo

import (
	"net"
	"os"
	"sort"
	"strings"
)

const maxIPs = 16 // the server accepts at most 16

func Hostname() string {
	h, err := os.Hostname()
	if err != nil || strings.TrimSpace(h) == "" {
		return "desconhecido"
	}
	if len(h) > 255 {
		h = h[:255]
	}
	return h
}

// LocalIPs lists the unicast addresses of interfaces that are up, without loopback and link-local ones, sorted and capped.
func LocalIPs() []string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return []string{}
	}
	set := map[string]bool{}
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := ifc.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipNet, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip := ipNet.IP
			if ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() || ip.IsMulticast() {
				continue
			}
			set[ip.String()] = true
		}
	}
	out := make([]string, 0, len(set))
	for ip := range set {
		out = append(out, ip)
	}
	sort.Strings(out)
	if len(out) > maxIPs {
		out = out[:maxIPs]
	}
	return out
}
