package telemetry

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/trinityrrocha/fullpassword/agent/internal/collect"
)

var t0 = time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)

func quiet() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

type fakeSrc struct {
	cpu      float64
	pingErr  error
	pings    int
	loss     bool
	memTotal uint64
}

func (f *fakeSrc) CPU() (float64, error) { return f.cpu, nil }
func (f *fakeSrc) Memory() (collect.Memory, error) {
	return collect.Memory{UsedPct: 70, Total: 16 << 30, Free: 5 << 30}, nil
}
func (f *fakeSrc) Disks() ([]collect.Disk, error) {
	return []collect.Disk{{Target: "C:", UsedPct: 61, Total: 500 << 30, Free: 195 << 30}}, nil
}
func (f *fakeSrc) Ping(_ context.Context, _ string, count int, _ time.Duration) (collect.PingResult, error) {
	f.pings++
	if f.pingErr != nil {
		return collect.PingResult{}, f.pingErr
	}
	if f.loss {
		return collect.PingResult{Sent: count}, nil
	}
	return collect.PingResult{Sent: count, RTTs: []float64{10, 20, 30}[:count]}, nil
}

type fakeSender struct {
	err  error
	got  [][]Sample
	fail int // fail this many calls first
}

func (s *fakeSender) Send(_ context.Context, b []Sample) error {
	if s.fail > 0 {
		s.fail--
		return errors.New("connection refused")
	}
	if s.err != nil {
		return s.err
	}
	s.got = append(s.got, b)
	return nil
}

func TestAggregatorMath(t *testing.T) {
	a := NewAggregator(t0)
	a.AddPing("1.1.1.1", collect.PingResult{Sent: 3, RTTs: []float64{10, 20, 30}})
	a.AddPing("1.1.1.1", collect.PingResult{Sent: 3, RTTs: []float64{20}}) // 2 lost
	a.AddPing("8.8.8.8", collect.PingResult{Sent: 3})                      // everything lost
	a.AddCPU(20)
	a.AddCPU(60)
	a.AddMemory(collect.Memory{UsedPct: 50, Total: 100, Free: 50})
	a.AddDisk(collect.Disk{Target: "C:", UsedPct: 61, Total: 500, Free: 195})
	got := a.Close(t0.Add(time.Minute))
	by := map[string]Sample{}
	for _, s := range got {
		by[s.Kind+"/"+s.Target] = s
	}
	p := by["ping/1.1.1.1"]
	if p.N != 6 || *p.LossPct != 33.33 || *p.LatencyMs != 20 {
		t.Fatalf("ping: n=%d loss=%v latency=%v", p.N, *p.LossPct, *p.LatencyMs)
	}
	if *p.JitterMs != 10 { // |20-10|, |30-20|, |20-30|
		t.Fatalf("jitter %v", *p.JitterMs)
	}
	lost := by["ping/8.8.8.8"]
	if *lost.LossPct != 100 || lost.LatencyMs != nil || lost.JitterMs != nil {
		t.Fatal("a fully lost window has 100% loss and no latency")
	}
	c := by["cpu/"]
	if *c.UsedPct != 40 || *c.MaxPct != 60 || c.N != 2 {
		t.Fatalf("cpu %+v", c)
	}
	if by["memory/"].TotalBytes == nil || *by["memory/"].FreeBytes != 50 || by["disk/C:"].Target != "C:" {
		t.Fatal("memory and disk carry their sizes")
	}
	if p.T != "2026-12-07T12:00:00Z" {
		t.Fatalf("a window is stamped with its start in the wire format: %s", p.T)
	}
	if len(a.Close(t0.Add(2*time.Minute))) != 0 {
		t.Fatal("Close resets the window")
	}
	raw, _ := json.Marshal(lost)
	if strings.Contains(string(raw), "latency_ms") {
		t.Fatal("absent latency is omitted from the JSON")
	}
}

func TestQueueBoundsAgeAndAtomicSave(t *testing.T) {
	path := filepath.Join(t.TempDir(), "q.json")
	now := t0
	q := LoadQueue(path, func() time.Time { return now })
	mk := func(at time.Time) Sample { u := 1.0; return Sample{T: stamp(at), Kind: "cpu", N: 1, UsedPct: &u} }
	var many []Sample
	for i := 0; i < MaxQueued+50; i++ {
		many = append(many, mk(now.Add(-time.Duration(i)*time.Second)))
	}
	if err := q.Add(many); err != nil {
		t.Fatal(err)
	}
	if q.Len() != MaxQueued || q.Dropped != 50 {
		t.Fatalf("len=%d dropped=%d: over the bound the oldest go", q.Len(), q.Dropped)
	}
	// reopening reads exactly what was saved
	if got := LoadQueue(path, func() time.Time { return now }).Len(); got != MaxQueued {
		t.Fatalf("reloaded %d", got)
	}
	// age: a day and a bit later everything is stale
	now = t0.Add(25 * time.Hour)
	if LoadQueue(path, func() time.Time { return now }).Len() != 0 {
		t.Fatal("samples older than 24 h are dropped")
	}
	// oldest first, and acknowledged samples leave
	now = t0
	q2 := LoadQueue(filepath.Join(t.TempDir(), "q2.json"), func() time.Time { return now })
	_ = q2.Add([]Sample{mk(now.Add(-3 * time.Second)), mk(now.Add(-2 * time.Second)), mk(now.Add(-1 * time.Second))})
	first := q2.Peek(2)
	if len(first) != 2 || first[0].T != stamp(now.Add(-3*time.Second)) {
		t.Fatal("Peek returns the oldest first")
	}
	_ = q2.Ack(2)
	if q2.Len() != 1 {
		t.Fatal("Ack removes what was delivered")
	}
	_ = q2.Ack(1)
	if raw, _ := os.ReadFile(q2.path); strings.TrimSpace(string(raw)) != "[]" {
		t.Fatalf("an empty queue is written as [], got %q", raw)
	}
	// a damaged file never blocks the agent
	bad := filepath.Join(t.TempDir(), "bad.json")
	_ = os.WriteFile(bad, []byte("{not json"), 0o600)
	if LoadQueue(bad, func() time.Time { return now }).Len() != 0 {
		t.Fatal("a damaged queue starts empty")
	}
	entries, _ := os.ReadDir(filepath.Dir(path))
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".tmp") {
			t.Fatalf("temp file left behind: %s", e.Name())
		}
	}
}

func TestSettingsClampAndDefaults(t *testing.T) {
	s := SettingsFrom(map[string]any{"ping_interval": json.Number("20"), "ping_count": json.Number("99"), "enable_cpu": false, "ping_targets": []any{"1.1.1.1", "", 7, "gw.example.com"}})
	if s.PingInterval != 20 || s.PingCount != 3 || s.CPU || len(s.PingTargets) != 2 {
		t.Fatalf("%+v", s)
	}
	d := SettingsFrom(nil)
	if d.Window != 60 || !d.Ping || len(d.PingTargets) != 2 {
		t.Fatalf("defaults: %+v", d)
	}
}

func newRunner(t *testing.T, src collect.Source, sender Sender, now *time.Time) (*Runner, *Queue) {
	t.Helper()
	q := LoadQueue(filepath.Join(t.TempDir(), "q.json"), func() time.Time { return *now })
	r := NewRunner(src, q, quiet())
	r.Now = func() time.Time { return *now }
	s := SettingsFrom(map[string]any{"telemetry_interval": json.Number("60"), "ping_interval": json.Number("10"), "cpu_interval": json.Number("10"), "memory_interval": json.Number("10"), "disk_interval": json.Number("30"), "ping_targets": []any{"1.1.1.1"}})
	r.SetSettings(&s)
	if sender != nil {
		r.SetSender(sender)
	}
	return r, q
}

func TestRunnerWindowsFollowTheInterval(t *testing.T) {
	now := t0
	src, send := &fakeSrc{cpu: 30}, &fakeSender{}
	r, q := newRunner(t, src, send, &now)
	ctx := context.Background()
	for i := 0; i < 59; i++ { // 59 s: nothing is closed yet
		r.Tick(ctx)
		now = now.Add(time.Second)
	}
	if len(send.got) != 0 || q.Len() != 0 {
		t.Fatal("a window closes only after telemetry_interval")
	}
	now = now.Add(time.Second)
	r.Tick(ctx) // at 60 s
	if len(send.got) != 1 {
		t.Fatalf("the window should have been sent: %d batches", len(send.got))
	}
	kinds := map[string]bool{}
	for _, s := range send.got[0] {
		kinds[s.Kind] = true
	}
	for _, k := range []string{"ping", "cpu", "memory", "disk"} {
		if !kinds[k] {
			t.Fatalf("missing %s in %v", k, kinds)
		}
	}
	// ping every 10 s inside a 60 s window: about 6 bursts of 3 echoes
	if src.pings < 5 || src.pings > 7 {
		t.Fatalf("ping ran %d times in a minute at a 10 s interval", src.pings)
	}
}

func TestRunnerOfflineQueueDeliversOnceInOrder(t *testing.T) {
	now := t0
	send := &fakeSender{fail: 1000} // the server is down
	r, q := newRunner(t, &fakeSrc{cpu: 10}, send, &now)
	ctx := context.Background()
	for i := 0; i < 5*60; i++ { // five minutes offline
		r.Tick(ctx)
		now = now.Add(time.Second)
	}
	if q.Len() == 0 || len(send.got) != 0 {
		t.Fatalf("offline: queued=%d delivered=%d", q.Len(), len(send.got))
	}
	queued := q.Len()
	// the server comes back
	send.fail = 0
	for i := 0; i < 5*60 && q.Len() > 0; i++ {
		r.Tick(ctx)
		now = now.Add(time.Second)
	}
	if q.Len() != 0 {
		t.Fatalf("the backlog should drain, %d left", q.Len())
	}
	total, last := 0, ""
	for _, b := range send.got {
		for _, s := range b {
			total++
			if s.T < last && s.Kind == "cpu" {
				t.Fatal("oldest windows first")
			}
			if s.Kind == "cpu" {
				last = s.T
			}
		}
	}
	if total < queued {
		t.Fatalf("delivered %d of %d queued", total, queued)
	}
	// and the queue file agrees (a crash right now would not resend)
	if LoadQueue(filepath.Join(filepath.Dir(r.Queue.path), "q.json"), func() time.Time { return now }).Len() != 0 {
		t.Fatal("the file on disk is empty after delivery")
	}
}

func TestRunnerBackoffGrowsAndIsBounded(t *testing.T) {
	now := t0
	send := &fakeSender{fail: 1000}
	r, _ := newRunner(t, &fakeSrc{cpu: 10}, send, &now)
	ctx := context.Background()
	attempts := 0
	counting := &countingSender{inner: send, n: &attempts}
	r.SetSender(counting)
	for i := 0; i < 20*60; i++ { // twenty minutes of a dead server
		r.Tick(ctx)
		now = now.Add(time.Second)
	}
	if attempts < 4 || attempts > 12 {
		t.Fatalf("%d attempts in 20 min: backoff should space them (5 s doubling up to 5 min)", attempts)
	}
}

type countingSender struct {
	inner Sender
	n     *int
}

func (c *countingSender) Send(ctx context.Context, b []Sample) error {
	*c.n++
	return c.inner.Send(ctx, b)
}

func TestRunnerDropsARefusedBatchAndSkipsUnsupported(t *testing.T) {
	now := t0
	send := &fakeSender{err: ErrRejected}
	src := &fakeSrc{cpu: 10, pingErr: collect.ErrUnsupported}
	r, q := newRunner(t, src, send, &now)
	ctx := context.Background()
	for i := 0; i < 61; i++ {
		r.Tick(ctx)
		now = now.Add(time.Second)
	}
	if q.Len() != 0 {
		t.Fatal("a batch the server refuses is dropped, not retried forever")
	}
	if src.pings != 1 {
		t.Fatalf("an unsupported collector is tried once, not every interval: %d", src.pings)
	}
}

func TestRunnerCollectsNothingWithoutSettings(t *testing.T) {
	now := t0
	src := &fakeSrc{cpu: 10}
	r, q := newRunner(t, src, &fakeSender{}, &now)
	r.SetSettings(nil) // not approved
	for i := 0; i < 120; i++ {
		r.Tick(context.Background())
		now = now.Add(time.Second)
	}
	if src.pings != 0 || q.Len() != 0 {
		t.Fatal("a pending or suspended agent collects and sends nothing")
	}
}

func TestOnceCollectsAndSendsImmediately(t *testing.T) {
	now := t0
	send := &fakeSender{}
	r, _ := newRunner(t, &fakeSrc{cpu: 25}, send, &now)
	r.Once(context.Background())
	if len(send.got) != 1 || len(send.got[0]) < 4 {
		t.Fatalf("Once should deliver one batch with every collector: %+v", send.got)
	}
}
