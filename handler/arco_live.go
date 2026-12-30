package handler

import (
	"context"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const arcoData = "mlcast_opera_plus_it_vmi"

func arcoFolder() string {
	home, e := os.UserHomeDir()
	if e != nil {
		return ""
	}
	return filepath.Join(home, ".nib", "arco-italy-v2")
}
func (s *Server) syncArco(manual bool) {
	f := &s.arco
	f.Lock()
	defer f.Unlock()
	if f.Busy || (!manual && time.Since(f.Checked) < time.Minute) {
		return
	}
	f.Busy = true
	f.Error = ""
	go func() {
		ctx, cancel := context.WithTimeout(s.serviceContext(), 5*time.Minute)
		defer cancel()
		python := filepath.Join(filepath.Dir(arcoFolder()), "arco-env", "bin", "python")
		cmd := exec.CommandContext(ctx, python, filepath.Join(s.Config.Paths.Resources, "arco_live.py"))
		output, err := cmd.CombinedOutput()
		f.Lock()
		defer f.Unlock()
		f.Busy = false
		f.Checked = time.Now().UTC()
		if err != nil {
			f.Error = "Download failed. Check access, network and the local Arco environment."
			if strings.Contains(string(output), "401") || strings.Contains(string(output), "403") {
				f.Error = "Access denied. Import a valid OPERA + DPC Access URL."
			}
		}
	}()
}
func (s *Server) handleArco(w http.ResponseWriter, r *http.Request) {
	if r.Method == "POST" {
		s.syncArco(true)
	}
	folder := arcoFolder()
	files, _ := filepath.Glob(filepath.Join(folder, "????-??-??T????.npy"))
	latest, start := "", ""
	for _, file := range files {
		t, e := time.Parse("2006-01-02T1504.npy", filepath.Base(file))
		if e != nil {
			continue
		}
		latest = t.Format(time.RFC3339)
		complete := true
		for i := 1; i <= 2; i++ {
			if _, e = os.Stat(filepath.Join(folder, t.Add(-time.Duration(i)*5*time.Minute).Format("2006-01-02T1504.npy"))); e != nil {
				complete = false
			}
		}
		if complete {
			start = t.Add(-10 * time.Minute).Format(time.RFC3339)
		}
	}
	s.arco.Lock()
	defer s.arco.Unlock()
	writeJSON(w, 200, map[string]any{"busy": s.arco.Busy, "error": s.arco.Error, "latest": latest, "start": start, "folder": folder, "count": len(files), "active": folder != "" && folder == s.dataRoot(arcoData)})
}
