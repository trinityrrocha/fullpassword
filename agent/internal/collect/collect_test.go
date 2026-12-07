package collect

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// The collectors must never start another program: its output is translated by the system language and it runs with the
// privileges of the service. (Three field failures in a row were things an English CI runner could not see.)
func TestNoCollectorStartsAProcess(t *testing.T) {
	for _, dir := range []string{".", "../telemetry"} {
		files, _ := filepath.Glob(filepath.Join(dir, "*.go"))
		for _, file := range files {
			if strings.HasSuffix(file, "_test.go") {
				continue
			}
			data, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(string(data), `"os/exec"`) {
				t.Fatalf("%s imports os/exec: collectors must use direct system calls only", file)
			}
		}
	}
}

// Runs the REAL collectors of the platform. On the Windows runner this exercises the Win32 calls for real, including a loopback echo.
func TestRealCollectors(t *testing.T) {
	if runtime.GOOS != "windows" && runtime.GOOS != "linux" {
		t.Skip("no collectors on this system")
	}
	src := NewSystem()
	if _, err := src.CPU(); err != nil && err != ErrWarmup {
		t.Fatalf("cpu (first reading): %v", err)
	}
	time.Sleep(400 * time.Millisecond)
	if pct, err := src.CPU(); err != nil || pct < 0 || pct > 100 {
		t.Fatalf("cpu: %v %v", pct, err)
	}
	m, err := src.Memory()
	if err != nil || m.Total == 0 || m.UsedPct <= 0 || m.UsedPct > 100 || m.Free > m.Total {
		t.Fatalf("memory: %+v %v", m, err)
	}
	disks, err := src.Disks()
	if err != nil || len(disks) == 0 {
		t.Fatalf("disks: %v %v", disks, err)
	}
	for _, d := range disks {
		if d.Total == 0 || d.UsedPct < 0 || d.UsedPct > 100 || d.Free > d.Total || d.Target == "" {
			t.Fatalf("disk %+v", d)
		}
	}
	if runtime.GOOS == "windows" {
		if len(disks[0].Target) != 2 || disks[0].Target[1] != ':' {
			t.Fatalf("a Windows volume is a drive letter: %q", disks[0].Target)
		}
		res, err := src.Ping(context.Background(), "127.0.0.1", 2, 2*time.Second)
		if err != nil || res.Sent != 2 || len(res.RTTs) == 0 {
			t.Fatalf("loopback ping: %+v %v", res, err)
		}
		// a name that does not exist is 100% loss, not an error
		lost, err := src.Ping(context.Background(), "nao-existe.invalid", 1, 500*time.Millisecond)
		if err != nil || lost.Sent != 1 || len(lost.RTTs) != 0 {
			t.Fatalf("unresolvable name: %+v %v", lost, err)
		}
	}
	for _, c := range SelfTest(context.Background(), src) {
		if !c.OK && !c.Skipped {
			t.Fatalf("self test %s: %s", c.Name, c.Detail)
		}
	}
}
