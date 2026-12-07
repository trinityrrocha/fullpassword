//go:build !windows

package sysinfo

import "runtime"

// The Linux agent comes later; these values keep the protocol test running on a development machine.
const OSName = "linux"

func OSVersion() string { return "dev (" + runtime.GOOS + ")" }
