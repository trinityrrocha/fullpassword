//go:build !windows

package main

import (
	"errors"
	"io"
)

var errWindowsOnly = errors.New("este comando existe só no Windows; use 'run' em primeiro plano durante o desenvolvimento")

func defaultStateDir() string                    { return "" }
func pauseIfDoubleClicked(_ io.Writer)           {}
func cmdService(_ []string) error                { return errWindowsOnly }
func cmdInstall(_ []string, _ io.Writer) error   { return errWindowsOnly }
func cmdUninstall(_ []string, _ io.Writer) error { return errWindowsOnly }
func cmdControl(_ string, _ io.Writer) error     { return errWindowsOnly }
