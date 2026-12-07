package telemetry

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"
)

const (
	// MaxQueued bounds the file: about 100 bytes a sample, so well under 1 MiB. Over it, the OLDEST samples go.
	MaxQueued = 5000
	// MaxAge: older samples are dropped (the server refuses anything older than 48 h anyway).
	MaxAge = 24 * time.Hour
)

// Queue holds samples that were not delivered yet. It is rewritten atomically, so a power cut leaves the old or the new file, never half.
type Queue struct {
	path    string
	samples []Sample
	now     func() time.Time
	Dropped int // samples lost to the bounds since the process started
}

// LoadQueue reads the file; a missing or damaged file starts an empty queue (telemetry is never worth blocking the agent for).
func LoadQueue(path string, now func() time.Time) *Queue {
	q := &Queue{path: path, now: now}
	data, err := os.ReadFile(path)
	if err != nil {
		return q
	}
	if json.Unmarshal(bytes.TrimSpace(data), &q.samples) != nil {
		q.samples = nil
	}
	q.trim()
	return q
}

func (q *Queue) Len() int { return len(q.samples) }

func (q *Queue) trim() {
	cutoff := q.now().Add(-MaxAge)
	kept := q.samples[:0]
	for _, s := range q.samples {
		if at, err := time.Parse(time.RFC3339, s.T); err == nil && at.After(cutoff) {
			kept = append(kept, s)
		} else {
			q.Dropped++
		}
	}
	q.samples = kept
	if over := len(q.samples) - MaxQueued; over > 0 {
		q.samples = append([]Sample(nil), q.samples[over:]...)
		q.Dropped += over
	}
}

func (q *Queue) Add(s []Sample) error {
	q.samples = append(q.samples, s...)
	q.trim()
	return q.Save()
}

// Peek returns up to n of the oldest samples (oldest first, so a backlog drains in order).
func (q *Queue) Peek(n int) []Sample {
	if n > len(q.samples) {
		n = len(q.samples)
	}
	return append([]Sample(nil), q.samples[:n]...)
}

func (q *Queue) Ack(n int) error {
	if n > len(q.samples) {
		n = len(q.samples)
	}
	q.samples = append([]Sample(nil), q.samples[n:]...)
	return q.Save()
}

func (q *Queue) Save() error {
	if q.path == "" {
		return errors.New("queue: no path")
	}
	list := q.samples
	if list == nil {
		list = []Sample{} // an empty queue is [], never null
	}
	data, err := json.Marshal(list)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(q.path), "telemetry-queue.*.tmp")
	if err != nil {
		return err
	}
	name := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(name)
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		_ = os.Remove(name)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(name)
		return err
	}
	if err := os.Rename(name, q.path); err != nil {
		_ = os.Remove(name)
		return err
	}
	return nil
}
