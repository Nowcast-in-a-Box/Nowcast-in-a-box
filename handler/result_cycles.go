package handler

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"time"
)

type resultCycle struct {
	RunID      string    `json:"run_id"`
	SampleID   string    `json:"sample_id"`
	InitTime   time.Time `json:"init_time"`
	HasMetrics bool      `json:"has_metrics,omitempty"`
	Waiting    bool      `json:"waiting_observations,omitempty"`
}

type savedSample struct {
	ID   string    `json:"sample_id"`
	Init time.Time `json:"init_time"`
}

var verificationAttempt = regexp.MustCompile(`^diagnostics/verification/[A-Za-z0-9_-]+$`)

func readResultJSON(file string, out any) bool {
	if resolved, err := filepath.EvalSymlinks(file); err != nil || resolved != file {
		return false
	}
	data, err := os.ReadFile(file)
	return err == nil && json.Unmarshal(data, out) == nil
}

func verificationSamples(root string, paths []string) []savedSample {
	for _, relative := range paths {
		if !verificationAttempt.MatchString(relative) {
			continue
		}
		attempt := filepath.Join(root, filepath.FromSlash(relative))
		info, err := os.Stat(attempt)
		if err != nil || !info.IsDir() {
			continue
		}
		db := filepath.Join(attempt, "verify.sqlite")
		if resolved, err := filepath.EvalSymlinks(db); err != nil || resolved != db {
			return nil
		}
		var provenance struct {
			Sample  savedSample
			Samples []savedSample
		}
		if !readResultJSON(filepath.Join(attempt, "provenance.json"), &provenance) {
			// The diagnostics viewer opens the latest available attempt.
			return nil
		}
		if len(provenance.Samples) > 0 {
			return provenance.Samples
		}
		return []savedSample{provenance.Sample}
	}
	return nil
}

func resultCycles(runs, view string, includePending bool) ([]resultCycle, error) {
	result := []resultCycle{}
	entries, err := os.ReadDir(runs)
	if os.IsNotExist(err) {
		return result, nil
	}
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		id := entry.Name()
		if !entry.IsDir() || !idPattern.MatchString(id) {
			continue
		}
		root := filepath.Join(runs, id)
		var manifest struct {
			ID, Schema   string
			Sample       savedSample
			Samples      []savedSample
			Diagnostics  []struct{ Kind, Status, Path string }
			Forecasts    map[string]json.RawMessage
			Observations struct{ Context, Target json.RawMessage }
		}
		if !readResultJSON(filepath.Join(root, "manifest.json"), &manifest) || manifest.ID != id ||
			(manifest.Schema != "nib.run.v1" && manifest.Schema != "nib.run.v2") {
			continue
		}
		samples := manifest.Samples
		if len(samples) == 0 {
			samples = []savedSample{manifest.Sample}
		}
		verifiedIDs := make(map[string]bool)
		waiting := false
		if view == "metrics" {
			var paths []string
			for i := len(manifest.Diagnostics) - 1; i >= 0; i-- {
				attempt := manifest.Diagnostics[i]
				if attempt.Kind == "verification" && (attempt.Status == "succeeded" || attempt.Status == "partial") {
					paths = append(paths, attempt.Path)
				}
			}
			verified := verificationSamples(root, paths)
			for _, sample := range verified {
				verifiedIDs[sample.ID] = true
			}
			hasTarget := len(manifest.Observations.Target) > 0 && string(manifest.Observations.Target) != "null"
			waiting = !hasTarget && len(manifest.Observations.Context) > 0 && string(manifest.Observations.Context) != "null" && manifest.Sample.ID != ""
			if includePending && len(manifest.Forecasts) > 0 && (hasTarget || waiting) {
				samples = append(verified, samples...)
			} else {
				samples = verified
			}
		} else {
			available := make(map[string]bool)
			for _, product := range mapProducts(runs, id) {
				available[product.Sample] = true
			}
			var mapped []savedSample
			for _, sample := range samples {
				if available[sample.ID] {
					mapped = append(mapped, sample)
				}
			}
			samples = mapped
		}
		seen := make(map[time.Time]bool)
		for _, sample := range samples {
			init := sample.Init.UTC()
			if sample.ID != "" && !init.IsZero() && !seen[init] {
				seen[init] = true
				result = append(result, resultCycle{RunID: id, SampleID: sample.ID, InitTime: init, HasMetrics: verifiedIDs[sample.ID], Waiting: waiting && !verifiedIDs[sample.ID]})
			}
		}
	}
	sort.SliceStable(result, func(i, j int) bool {
		if !result[i].InitTime.Equal(result[j].InitTime) {
			return result[i].InitTime.After(result[j].InitTime)
		}
		return result[i].RunID > result[j].RunID
	})
	return result, nil
}

func (s *Server) handleResultCycles(w http.ResponseWriter, r *http.Request) {
	view := r.URL.Query().Get("view")
	if view != "map" && view != "metrics" {
		http.Error(w, "unknown result view", http.StatusBadRequest)
		return
	}
	runs, err := filepath.EvalSymlinks(s.currentConfig().Paths.Runs)
	if os.IsNotExist(err) {
		writeJSON(w, http.StatusOK, []resultCycle{})
		return
	}
	if err != nil {
		runtimeError(w, http.StatusInternalServerError, err)
		return
	}
	cycles, err := resultCycles(runs, view, r.URL.Query().Get("include_pending") == "1")
	if err != nil {
		runtimeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, cycles)
}
