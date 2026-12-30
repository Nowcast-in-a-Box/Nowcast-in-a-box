package handler

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDPCWindowsAcrossMidnight(t *testing.T) {
	root := t.TempDir()
	first := time.Date(2026, 12, 25, 23, 40, 0, 0, time.UTC)
	write := func(i int) {
		t.Helper()
		name := "dpc_sri." + first.Add(time.Duration(i)*5*time.Minute).Format("200601021504") + ".tif"
		if err := os.WriteFile(filepath.Join(root, name), []byte("test"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	start := first.Format(time.RFC3339)
	for i := 0; i < 5; i++ {
		write(i)
	}
	index, _ := dpcIndex(root)
	if dpcLatestWindow(index) != "" {
		t.Fatal("incomplete window")
	}
	write(5)
	index, scan := dpcIndex(root)
	if dpcLatestWindow(index) != start || scan.Latest != "2026-12-26T00:05:00Z" {
		t.Fatal(scan)
	}
	for i := 6; i < 18; i++ {
		if i != 11 {
			write(i)
		}
	}
	index, _ = dpcIndex(root)
	if dpcComplete(index, start) {
		t.Fatal("missing observation accepted")
	}
	write(11)
	index, _ = dpcIndex(root)
	if !dpcComplete(index, start) || dpcComplete(index, "invalid") {
		t.Fatal("wrong verification readiness")
	}
}
