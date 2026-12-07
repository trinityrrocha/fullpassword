package telemetry

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/trinityrrocha/fullpassword/agent/internal/collect"
)

const (
	batchSize     = 200 // the server accepts up to 200 samples a request
	batchesPerRun = 5   // catching up is bounded: a long backlog never turns into a burst
	catchUpPause  = 10 * time.Second
	maxBackoff    = 5 * time.Minute
)

// Sender delivers one batch. ErrRejected means the server refused the batch itself (not a transient failure): it is dropped, so one
// bad batch can never block the queue forever.
type Sender interface {
	Send(ctx context.Context, samples []Sample) error
}

var ErrRejected = errors.New("batch refused by the server")

// Runner collects on the schedule of the applied configuration, closes a window every telemetry_interval into the queue and
// sends the queue. It runs apart from the heartbeat: slow probes never delay presence, and a failing upload never affects it.
type Runner struct {
	Src   collect.Source
	Queue *Queue
	Log   *slog.Logger
	Now   func() time.Time

	mu     sync.Mutex
	set    *Settings
	sender Sender

	agg         *Aggregator
	windowEnd   time.Time
	next        map[string]time.Time
	unsupported map[string]bool
	nextSend    time.Time
	failures    int
}

func NewRunner(src collect.Source, q *Queue, log *slog.Logger) *Runner {
	return &Runner{Src: src, Queue: q, Log: log, Now: time.Now, next: map[string]time.Time{}, unsupported: map[string]bool{}}
}

// SetSettings applies the collection settings; nil stops collecting (the agent is not approved, or was suspended).
func (r *Runner) SetSettings(s *Settings) { r.mu.Lock(); r.set = s; r.mu.Unlock() }
func (r *Runner) SetSender(s Sender)      { r.mu.Lock(); r.sender = s; r.mu.Unlock() }

func (r *Runner) snapshot() (*Settings, Sender) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.set == nil {
		return nil, r.sender
	}
	c := *r.set
	return &c, r.sender
}

func (r *Runner) due(key string, now time.Time, seconds int) bool {
	if t, ok := r.next[key]; ok && now.Before(t) {
		return false
	}
	r.next[key] = now.Add(time.Duration(seconds) * time.Second)
	return true
}

func (r *Runner) skip(kind string, err error) bool {
	if errors.Is(err, collect.ErrUnsupported) {
		if !r.unsupported[kind] {
			r.unsupported[kind] = true
			r.Log.Info("collector not available on this system; skipped", "collector", kind)
		}
		return true
	}
	return false
}

func (r *Runner) sample(ctx context.Context, set Settings, now time.Time, force bool) {
	if set.Ping && !r.unsupported["ping"] && (force || r.due("ping", now, set.PingInterval)) {
		for _, target := range set.PingTargets {
			res, err := r.Src.Ping(ctx, target, set.PingCount, time.Duration(set.PingTimeout)*time.Millisecond)
			if err != nil {
				if !r.skip("ping", err) {
					r.Log.Warn("ping failed", "target", target, "error", err.Error())
				}
				break
			}
			r.agg.AddPing(target, res)
		}
	}
	if set.CPU && !r.unsupported["cpu"] && (force || r.due("cpu", now, set.CPUInterval)) {
		if pct, err := r.Src.CPU(); err == nil {
			r.agg.AddCPU(pct)
		} else if !errors.Is(err, collect.ErrWarmup) && !r.skip("cpu", err) {
			r.Log.Warn("cpu reading failed", "error", err.Error())
		}
	}
	if set.Memory && !r.unsupported["memory"] && (force || r.due("memory", now, set.MemInterval)) {
		if m, err := r.Src.Memory(); err == nil {
			r.agg.AddMemory(m)
		} else if !r.skip("memory", err) {
			r.Log.Warn("memory reading failed", "error", err.Error())
		}
	}
	if set.Disk && !r.unsupported["disk"] && (force || r.due("disk", now, set.DiskInterval)) {
		if disks, err := r.Src.Disks(); err == nil {
			for _, d := range disks {
				r.agg.AddDisk(d)
			}
		} else if !r.skip("disk", err) {
			r.Log.Warn("disk reading failed", "error", err.Error())
		}
	}
}

func (r *Runner) flush(now time.Time) {
	samples := r.agg.Close(now)
	if len(samples) == 0 {
		return
	}
	if err := r.Queue.Add(samples); err != nil {
		r.Log.Warn("could not save the telemetry queue", "error", err.Error())
	}
}

func (r *Runner) send(ctx context.Context, sender Sender, now time.Time, force bool) {
	if sender == nil || r.Queue.Len() == 0 || (!force && now.Before(r.nextSend)) {
		return
	}
	for i := 0; i < batchesPerRun && r.Queue.Len() > 0; i++ {
		batch := r.Queue.Peek(batchSize)
		err := sender.Send(ctx, batch)
		switch {
		case err == nil:
			r.failures = 0
		case errors.Is(err, ErrRejected):
			r.Log.Warn("the server refused a telemetry batch; dropping it", "samples", len(batch), "error", err.Error())
		default:
			r.failures++
			wait := 5 * time.Second
			for j := 1; j < r.failures && wait < maxBackoff; j++ {
				wait *= 2
			}
			if wait > maxBackoff {
				wait = maxBackoff
			}
			r.nextSend = now.Add(wait)
			r.Log.Warn("telemetry not delivered; keeping it in the queue", "queued", r.Queue.Len(), "retry_in", wait.String(), "error", err.Error())
			return
		}
		if err := r.Queue.Ack(len(batch)); err != nil {
			r.Log.Warn("could not update the telemetry queue", "error", err.Error())
			return
		}
	}
	r.nextSend = now
	if r.Queue.Len() > 0 {
		r.nextSend = now.Add(catchUpPause)
	}
}

// Tick runs whatever is due now. Call it about once a second.
func (r *Runner) Tick(ctx context.Context) {
	set, sender := r.snapshot()
	if set == nil {
		r.agg = nil
		return
	}
	now := r.Now()
	if r.agg == nil {
		r.agg, r.windowEnd = NewAggregator(now), now.Add(time.Duration(set.Window)*time.Second)
	}
	r.sample(ctx, *set, now, false)
	if !now.Before(r.windowEnd) {
		r.flush(now)
		r.windowEnd = now.Add(time.Duration(set.Window) * time.Second)
	}
	r.send(ctx, sender, now, false)
}

// Once samples every enabled collector now, closes the window and sends: for bounded runs (diagnostics, tests) that must not wait for a schedule.
func (r *Runner) Once(ctx context.Context) {
	set, sender := r.snapshot()
	if set == nil {
		return
	}
	now := r.Now()
	r.agg = NewAggregator(now)
	r.sample(ctx, *set, now, true) // the first CPU reading only primes the counter
	time.Sleep(300 * time.Millisecond)
	r.sample(ctx, *set, r.Now(), true)
	r.flush(r.Now())
	r.send(ctx, sender, r.Now(), true)
}

func (r *Runner) Run(ctx context.Context) {
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			r.Tick(ctx)
		}
	}
}
