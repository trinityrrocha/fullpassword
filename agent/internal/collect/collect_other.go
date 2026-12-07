//go:build !windows && !linux

package collect

import (
	"context"
	"time"
)

type system struct{}

func NewSystem() Source { return system{} }

func (system) CPU() (float64, error)   { return 0, ErrUnsupported }
func (system) Memory() (Memory, error) { return Memory{}, ErrUnsupported }
func (system) Disks() ([]Disk, error)  { return nil, ErrUnsupported }
func (system) Ping(context.Context, string, int, time.Duration) (PingResult, error) {
	return PingResult{}, ErrUnsupported
}
