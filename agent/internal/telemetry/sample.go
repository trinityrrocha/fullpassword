// Package telemetry turns raw readings into the aggregates the server stores, keeps them in a bounded queue on disk
// while the server cannot be reached, and sends them in signed batches.
package telemetry

import (
	"math"
	"sort"
	"time"

	"github.com/trinityrrocha/fullpassword/agent/internal/collect"
)

// Sample is one row of the wire contract (docs/monitor-agents.md, "Telemetria").
type Sample struct {
	T          string   `json:"t"`
	Kind       string   `json:"kind"`
	Target     string   `json:"target,omitempty"`
	N          int      `json:"n"`
	LossPct    *float64 `json:"loss_pct,omitempty"`
	LatencyMs  *float64 `json:"latency_ms,omitempty"`
	JitterMs   *float64 `json:"jitter_ms,omitempty"`
	UsedPct    *float64 `json:"used_pct,omitempty"`
	MaxPct     *float64 `json:"max_pct,omitempty"`
	TotalBytes *uint64  `json:"total_bytes,omitempty"`
	FreeBytes  *uint64  `json:"free_bytes,omitempty"`
}

func f(v float64) *float64 { v = math.Round(v*100) / 100; return &v }

// stamp is the wire format of a time: UTC, seconds, trailing Z (the server refuses anything else).
func stamp(t time.Time) string { return t.UTC().Truncate(time.Second).Format("2006-01-02T15:04:05Z") }

type pingAcc struct {
	sent, received int
	sumRTT         float64
	jitterSum      float64
	jitterN        int
	last           float64
	haveLast       bool
}

type levelAcc struct {
	n     int
	sum   float64
	max   float64
	total uint64
	free  uint64
}

func (a *levelAcc) add(pct float64, total, free uint64) {
	a.n++
	a.sum += pct
	if pct > a.max {
		a.max = pct
	}
	a.total, a.free = total, free // the latest reading of the window
}

// Aggregator folds the readings of one window. Close returns the samples and starts a fresh window.
type Aggregator struct {
	start  time.Time
	ping   map[string]*pingAcc
	cpu    levelAcc
	memory levelAcc
	disks  map[string]*levelAcc
}

func NewAggregator(start time.Time) *Aggregator {
	return &Aggregator{start: start, ping: map[string]*pingAcc{}, disks: map[string]*levelAcc{}}
}

func (a *Aggregator) AddPing(target string, r collect.PingResult) {
	p := a.ping[target]
	if p == nil {
		p = &pingAcc{}
		a.ping[target] = p
	}
	p.sent += r.Sent
	for _, rtt := range r.RTTs {
		p.received++
		p.sumRTT += rtt
		if p.haveLast {
			p.jitterSum += math.Abs(rtt - p.last)
			p.jitterN++
		}
		p.last, p.haveLast = rtt, true
	}
}

func (a *Aggregator) AddCPU(pct float64)         { a.cpu.add(pct, 0, 0) }
func (a *Aggregator) AddMemory(m collect.Memory) { a.memory.add(m.UsedPct, m.Total, m.Free) }
func (a *Aggregator) AddDisk(d collect.Disk) {
	acc := a.disks[d.Target]
	if acc == nil {
		acc = &levelAcc{}
		a.disks[d.Target] = acc
	}
	acc.add(d.UsedPct, d.Total, d.Free)
}

// Close returns the window as samples and resets the aggregator to start at `end`.
func (a *Aggregator) Close(end time.Time) []Sample {
	t := stamp(a.start)
	var out []Sample
	targets := make([]string, 0, len(a.ping))
	for k := range a.ping {
		targets = append(targets, k)
	}
	sort.Strings(targets)
	for _, target := range targets {
		p := a.ping[target]
		if p.sent == 0 {
			continue
		}
		s := Sample{T: t, Kind: "ping", Target: target, N: min(p.sent, 1000), LossPct: f(100 * float64(p.sent-p.received) / float64(p.sent))}
		if p.received > 0 {
			s.LatencyMs = f(p.sumRTT / float64(p.received))
			if p.jitterN > 0 {
				s.JitterMs = f(p.jitterSum / float64(p.jitterN))
			} else {
				s.JitterMs = f(0)
			}
		}
		out = append(out, s)
	}
	level := func(kind, target string, l levelAcc) {
		if l.n == 0 {
			return
		}
		s := Sample{T: t, Kind: kind, Target: target, N: min(l.n, 1000), UsedPct: f(l.sum / float64(l.n)), MaxPct: f(l.max)}
		if l.total > 0 {
			total, free := l.total, l.free
			s.TotalBytes, s.FreeBytes = &total, &free
		}
		out = append(out, s)
	}
	level("cpu", "", a.cpu)
	level("memory", "", a.memory)
	volumes := make([]string, 0, len(a.disks))
	for k := range a.disks {
		volumes = append(volumes, k)
	}
	sort.Strings(volumes)
	for _, v := range volumes {
		level("disk", v, *a.disks[v])
	}
	*a = *NewAggregator(end)
	return out
}
