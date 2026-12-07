//go:build windows

package sysinfo

import (
	"fmt"

	"golang.org/x/sys/windows"
)

const OSName = "windows"

// OSVersion reports e.g. "Windows 11 (10.0.22631)". RtlGetVersion is not subject to the manifest-based version lie of GetVersionEx.
func OSVersion() string {
	v := windows.RtlGetVersion()
	name := "Windows"
	if v.MajorVersion == 10 && v.BuildNumber >= 22000 {
		name = "Windows 11"
	} else if v.MajorVersion == 10 {
		name = "Windows 10"
	}
	return fmt.Sprintf("%s (%d.%d.%d)", name, v.MajorVersion, v.MinorVersion, v.BuildNumber)
}
