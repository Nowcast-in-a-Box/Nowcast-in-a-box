package handler

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"time"

	"github.com/Nowcast-in-a-Box/Nowcast-in-a-box/handler/internal/platform"
)

//go:embed dpc_target.py
var dpcTarget string

// RadarScan describes the reader's last scan, including times that do not
// yet form a contiguous input window. Never infer arrival from file mtime.
type RadarScan struct {
	Duplicate  string `json:"duplicate,omitempty"`
	Incomplete string `json:"incomplete,omitempty"`

	Folder  string   `json:"folder,omitempty"`
	Latest  string   `json:"latest,omitempty"`
	File    string   `json:"file,omitempty"`
	Missing []string `json:"missing,omitempty"`
}

type pendingCheck struct {
	Arco       bool      `json:"arco,omitempty"`
	DPC        bool      `json:"dpc,omitempty"`
	Echo       bool      `json:"echo,omitempty"`
	Run        string    `json:"run"`
	Folder     string    `json:"folder"`
	Starts     []string  `json:"starts"`
	RetryAfter time.Time `json:"retry_after,omitempty"`
}

type radarManifest struct {
	Sample struct {
		Start string `json:"context_start_time"`
		Init  string `json:"init_time"`
	}
	Samples      []struct{ Path string }
	Observations map[string]map[string]any
	Diagnostics  []struct{ Kind, Status string }
}

func radarChildren(root string) ([]string, error) {
	var m radarManifest
	if !readResultJSON(filepath.Join(root, "manifest.json"), &m) {
		return nil, fmt.Errorf("cannot read forecast manifest")
	}
	if len(m.Samples) == 0 {
		return []string{root}, nil
	}
	var dirs []string
	for _, sample := range m.Samples {
		rel := filepath.FromSlash(sample.Path)
		if !filepath.IsLocal(rel) || filepath.Dir(rel) != "samples" {
			return nil, fmt.Errorf("invalid sample path")
		}
		dirs = append(dirs, filepath.Join(root, rel))
	}
	return dirs, nil
}

// Suppress metrics only in this execution's copy. The saved request retains
// the original models, methods, thresholds and region for the later check.
func (s *Server) deferRadarMetrics(id, root, data string, r *RuntimeRequest) error {
	if (!ireneSource(r.DataID) && r.DataID != arcoData) || len(r.Metrics) == 0 {
		return nil
	}
	s.jobsMu.Lock()
	trigger := s.jobs[id].TriggerID
	s.jobsMu.Unlock()
	if trigger == "" {
		return nil
	}
	dirs, err := radarChildren(root)
	if err != nil {
		return err
	}
	pending := pendingCheck{Arco: r.DataID == arcoData, DPC: r.DataID == ireneData, Run: id, Folder: data, Echo: r.DataID == "cma_radar" && len(r.Models) == 1 && r.Models[0] == ireneModel}
	for _, dir := range dirs {
		var m radarManifest
		if !readResultJSON(filepath.Join(dir, "manifest.json"), &m) {
			return fmt.Errorf("cannot read sample manifest")
		}
		if m.Observations["target"] == nil {
			pending.Starts = append(pending.Starts, m.Sample.Start)
		}
	}
	if len(pending.Starts) == 0 {
		return nil
	}
	if err = s.updateTrigger(trigger, func(t *Trigger) { t.Pending = append(t.Pending, pending) }); err != nil {
		return err
	}
	r.Metrics = nil
	return nil
}

func (s *Server) scheduleRadarVerification(t *Trigger) {
	// Reuse the poll's reader index. At most one backfill enters the normal
	// execution queue per poll, after admission of any new forecast.
	ready := map[string]bool{}
	echoReady := map[string]bool{}
	for _, w := range t.windows {
		echoReady[w.Start] = w.EchoTargetAvailable != nil && *w.EchoTargetAvailable
		ready[w.Start] = w.TargetAvailable != nil && *w.TargetAvailable
	}
	for _, p := range t.Pending {
		if !idPattern.MatchString(p.Run) || time.Now().Before(p.RetryAfter) {
			continue
		}
		dataID := "cma_radar"
		if p.Arco {
			dataID = arcoData
		}
		if p.DPC {
			dataID = ireneData
		}
		if p.Folder != s.dataRoot(dataID) {
			if t.VerificationError == "" {
				s.updateTrigger(t.ID, func(x *Trigger) { x.VerificationError = "Restore the original radar folder to verify saved runs." })
			}
			continue
		}
		complete := true
		var scans map[time.Time]bool
		if p.DPC {
			scans, _ = dpcIndex(p.Folder)
		}
		for _, start := range p.Starts {
			if p.DPC {
				if !dpcComplete(scans, start) {
					complete = false
					break
				}
				continue
			}
			if _, known := ready[start]; !known && len(start) >= 10 && (len(t.windows) == 500 || t.StartSource == triggerStartOrder) {
				stamp, err := time.Parse(time.RFC3339, start)
				if err == nil {
					page, e := s.listSamples(s.serviceContext(), dataID, 0, 500, stamp.Format("20060102"))
					if e == nil {
						for _, w := range decodeSampleWindows(page) {
							echoReady[w.Start] = w.EchoTargetAvailable != nil && *w.EchoTargetAvailable
							ready[w.Start] = w.TargetAvailable != nil && *w.TargetAvailable
						}
					}
				}
			}
			if !ready[start] && !(p.Echo && echoReady[start]) {
				complete = false
				break
			}
		}
		if !complete {
			continue
		}
		s.recoveryMu.Lock()
		s.jobsMu.Lock()
		if s.stopping {
			s.jobsMu.Unlock()
			s.recoveryMu.Unlock()
			return
		}
		e, err := s.reserveExecution(p.Run)
		s.jobsMu.Unlock()
		s.recoveryMu.Unlock()
		if err != nil {
			return
		}
		s.enqueueExecution(e, func(err error) {
			if err == nil {
				err = s.verifySavedRadar(t.ID, p)
			}
			updateErr := s.updateTrigger(t.ID, func(current *Trigger) {
				for i, v := range current.Pending {
					if v.Run != p.Run {
						continue
					}
					if err != nil {
						current.VerificationError = err.Error()
						current.Pending[i].RetryAfter = time.Now().UTC().Add(2 * time.Minute)
					} else {
						current.VerificationError = ""
						current.VerifiedRun = p.Run
						current.Pending = slices.Delete(current.Pending, i, i+1)
					}
					break
				}
			})
			if updateErr != nil {
				s.note("update deferred verification: " + updateErr.Error())
			}
		})
		return
	}
}

func (s *Server) verifySavedRadar(trigger string, p pendingCheck) error {
	root := filepath.Join(s.Config.Paths.Runs, p.Run)
	var job Job
	if !readResultJSON(filepath.Join(root, "job.json"), &job) || job.ID != p.Run || job.TriggerID != trigger || (!ireneSource(job.Request.DataID) && job.Request.DataID != arcoData) || p.Arco != (job.Request.DataID == arcoData) || p.DPC != (job.Request.DataID == ireneData) || len(job.Request.Metrics) == 0 {
		return fmt.Errorf("saved radar request unavailable")
	}
	var m radarManifest
	if !readResultJSON(filepath.Join(root, "manifest.json"), &m) {
		return fmt.Errorf("saved radar manifest unavailable")
	}
	for _, d := range m.Diagnostics {
		if d.Kind == "verification" && d.Status == "succeeded" {
			return nil
		}
	}
	data, catalog, err := s.dataPaths(job.Request.DataID)
	if err != nil {
		return err
	}
	if data != p.Folder {
		return fmt.Errorf("radar folder changed")
	}
	dirs, err := radarChildren(root)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(s.serviceContext(), 30*time.Minute)
	defer cancel()
	for _, dir := range dirs {
		if err = s.attachRadarTarget(ctx, dir, data, catalog, job.Request); err != nil {
			return err
		}
	}
	cfg := map[string]any{"version": 2, "run": "/run", "metrics": job.Request.Metrics, "verification_models": job.Request.VerificationModels}
	op, err := s.prepareDiagnostics(p.Run, cfg)
	if err != nil {
		return err
	}
	result := s.executeDiagnostics(p.Run, op)
	if result.Status != "succeeded" {
		return fmt.Errorf("verification %s: %s", result.Status, result.Error)
	}
	return nil
}

// Re-ingest through the existing isolated reader into temporary storage.
// Publish only the target cube, never replace forecasts or the input context.
func (s *Server) attachRadarTarget(ctx context.Context, dir, data, catalog string, r RuntimeRequest) error {
	path := filepath.Join(dir, "manifest.json")
	var original radarManifest
	if !readResultJSON(path, &original) {
		return fmt.Errorf("cannot load saved radar sample")
	}
	if original.Observations["target"] != nil && r.DataID != ireneData {
		return nil
	}
	if r.DataID == ireneData {
		args := []string{"run", "--rm", "--pull=never", "--network", "none", "--platform", irenePlatform, "--read-only", "--tmpfs", "/tmp", "-v", volumeSpec(dir, "/run", false), "-v", volumeSpec(data, "/data", true)}
		if u := platform.ContainerUser(); u != "" {
			args = append(args, "--user", u)
		}
		args = append(args, "--entrypoint", "/opt/venv/bin/python", dpcReaderImage, "-c", dpcTarget, "--run", "/run", "--data", "/data")
		code, out, e := s.docker(ctx, args...)
		if e != nil || code != 0 {
			return fmt.Errorf("attach DPC observations: %v %s", e, out)
		}
		return nil
	}
	first, err := time.Parse(time.RFC3339, original.Sample.Start)
	if err != nil {
		return err
	}
	scratch, err := os.MkdirTemp(dir, ".observations-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(scratch)
	args, err := s.readerCommandArgs(r.DataID, data, catalog, "--event", first.UTC().Format("20060102"), "--start", original.Sample.Start, "--runs", "/workspace", "--id", "observed", "--atlas-revision", s.Config.Runtime.AtlasRevision)
	args = radarProfile(r, args)
	if err != nil {
		return err
	}
	if r.CenterLon != 0 || r.CenterLat != 0 {
		args = append(args, "--center-lon", strconv.FormatFloat(r.CenterLon, 'f', -1, 64), "--center-lat", strconv.FormatFloat(r.CenterLat, 'f', -1, 64))
	}
	args = append([]string{"-v", volumeSpec(scratch, "/workspace", false)}, args...)
	if err = s.runStage(ctx, dir, filepath.Base(scratch)[1:], "read-target", args...); err != nil {
		return err
	}
	observed := filepath.Join(scratch, "observed")
	var fresh radarManifest
	if !readResultJSON(filepath.Join(observed, "manifest.json"), &fresh) || original.Sample != fresh.Sample || fresh.Observations["context"]["sha256"] != original.Observations["context"]["sha256"] {
		return fmt.Errorf("radar context differs from the frozen forecast")
	}
	target := fresh.Observations["target"]
	if target["path"] != "inputs/target.npz" {
		return fmt.Errorf("matching observations are incomplete")
	}
	src := filepath.Join(observed, "inputs", "target.npz")
	dst := filepath.Join(dir, "inputs", "target.npz")
	if real, e := filepath.EvalSymlinks(filepath.Dir(dst)); e != nil || real != filepath.Dir(dst) {
		return fmt.Errorf("invalid input directory")
	}
	if err = os.Link(src, dst); err != nil && !os.IsExist(err) {
		return err
	}
	if real, e := filepath.EvalSymlinks(dst); e != nil || real != dst {
		return fmt.Errorf("invalid target path")
	}
	raw, err := os.ReadFile(dst)
	if err != nil || fmt.Sprintf("%x", sha256.Sum256(raw)) != target["sha256"] {
		return fmt.Errorf("observation checksum mismatch")
	}
	var manifest map[string]any
	if !readResultJSON(path, &manifest) {
		return fmt.Errorf("invalid saved manifest")
	}
	original.Observations["target"] = target
	manifest["observations"] = original.Observations
	payload, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return err
	}
	temp := filepath.Join(scratch, "updated.json")
	if err = os.WriteFile(temp, payload, 0644); err != nil {
		return err
	}
	return os.Rename(temp, path)
}
