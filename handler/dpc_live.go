package handler

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/Nowcast-in-a-Box/Nowcast-in-a-box/handler/internal/platform"
)

const dpcReaderImage = "nib-ingestion:dpc-sri-geotiff-v1"

type dpcFeed struct {
	sync.Mutex
	Busy    bool      `json:"busy"`
	Error   string    `json:"error,omitempty"`
	Checked time.Time `json:"checked"`
}

func (s *Server) dpcFolder() string { return filepath.Join(s.Config.Paths.Artifacts, "dpc-live") }

// Only this data container has outbound access. It receives no run or weight mounts.
func (s *Server) syncDPC(manual bool) {
	f := &s.dpc
	f.Lock()
	defer f.Unlock()
	if f.Busy || (!manual && time.Since(f.Checked) < time.Minute) {
		return
	}
	f.Busy = true
	f.Error = ""
	go func() {
		err := s.fetchDPC()
		f.Lock()
		defer f.Unlock()
		f.Busy = false
		f.Checked = time.Now().UTC()
		if err != nil {
			f.Error = err.Error()
		}
	}()
}

func (s *Server) fetchDPC() error {
	root := s.dpcFolder()
	if err := os.MkdirAll(root, 0700); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(s.serviceContext(), 6*time.Minute)
	defer cancel()
	args := []string{"run", "--rm", "--pull=never", "--platform", irenePlatform, "--read-only", "--tmpfs", "/tmp", "-v", volumeSpec(root, "/cache", false)}
	if u := platform.ContainerUser(); u != "" {
		args = append(args, "--user", u)
	}
	args = append(args, "--entrypoint", "/opt/venv/bin/python", dpcReaderImage, "-c", `from pathlib import Path
from adapters.dpc_sri_geotiff.online_ingest import download_window
root=Path("/cache")
_, end=download_window(root,None)
download_window(root,end,count=18)
`)
	code, out, err := s.docker(ctx, args...)
	if err != nil || code != 0 {
		msg := strings.TrimSpace(string(out))
		if len(msg) > 400 {
			msg = msg[len(msg)-400:]
		}
		if msg == "" {
			msg = fmt.Sprint(err)
		}
		return fmt.Errorf("DPC download failed: %s", msg)
	}
	return nil
}

func dpcIndex(root string) (map[time.Time]bool, RadarScan) {
	index := map[time.Time]bool{}
	scan := RadarScan{Folder: root}
	_ = filepath.WalkDir(root, func(path string, d os.DirEntry, e error) error {
		if e != nil || !d.Type().IsRegular() {
			return nil
		}
		m := sriStamp.FindStringSubmatch(d.Name())
		if m == nil {
			return nil
		}
		t, e := time.Parse("200601021504", m[1])
		if e != nil {
			return nil
		}
		index[t] = true
		if v := t.Format(time.RFC3339); v > scan.Latest {
			scan.Latest = v
			scan.File = d.Name()
		}
		return nil
	})
	return index, scan
}

func dpcComplete(index map[time.Time]bool, start string) bool {
	first, err := time.Parse(time.RFC3339, start)
	if err != nil {
		return false
	}
	for i := 6; i < 18; i++ {
		if !index[first.UTC().Add(time.Duration(i)*5*time.Minute)] {
			return false
		}
	}
	return true
}

func dpcLatestWindow(index map[time.Time]bool) string {
	var last time.Time
	for end := range index {
		if !end.After(last) {
			continue
		}
		ok := true
		for i := 1; i < 6; i++ {
			if !index[end.Add(-time.Duration(i)*5*time.Minute)] {
				ok = false
				break
			}
		}
		if ok {
			last = end
		}
	}
	if last.IsZero() {
		return ""
	}
	return last.Add(-25 * time.Minute).UTC().Format(time.RFC3339)
}

func (s *Server) handleDPC(w http.ResponseWriter, r *http.Request) {
	if r.Method == "POST" {
		s.syncDPC(true)
	}
	index, scan := dpcIndex(s.dpcFolder())
	start := dpcLatestWindow(index)
	active := s.dataRoot(ireneData) == scan.Folder
	s.dpc.Lock()
	feed := map[string]any{"busy": s.dpc.Busy, "error": s.dpc.Error}
	if !s.dpc.Checked.IsZero() {
		feed["checked"] = s.dpc.Checked
	}
	s.dpc.Unlock()
	writeJSON(w, 200, map[string]any{"start": start, "ready": start != "", "feed": feed, "scan": scan, "count": len(index), "active": active})
}
