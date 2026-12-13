package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

type mapProduct struct {
	ModelID     string `json:"model_id"`
	RunID       string `json:"run_id"`
	Model       string `json:"model"`
	Sample      string `json:"sample"`
	Forecast    string `json:"forecast"`
	Observation string `json:"observation,omitempty"`
}

var mapProductFile = regexp.MustCompile(`^(samples/[A-Za-z0-9_-]+/)?diagnostics/visualization/[A-Za-z0-9_-]+/(observed/)?(viewer\.json|weather/frame-[0-9]+\.tif)$`)

func mapProductPath(root, relative string) (string, bool) {
	if !mapProductFile.MatchString(relative) {
		return "", false
	}
	file := filepath.Join(root, filepath.FromSlash(relative))
	resolved, err := filepath.EvalSymlinks(file)
	if err != nil || resolved != file {
		return "", false
	}
	info, err := os.Stat(file)
	return file, err == nil && info.Mode().IsRegular()
}

func mapProducts(runs, id string) []mapProduct {
	if !idPattern.MatchString(id) {
		return nil
	}
	root := filepath.Join(runs, id)
	manifestFile := filepath.Join(root, "manifest.json")
	if resolved, err := filepath.EvalSymlinks(manifestFile); err != nil || resolved != manifestFile {
		return nil
	}
	var manifest struct {
		ID, Schema string
		ModelNames map[string]string `json:"model_names"`
		Sample     struct {
			ID string `json:"sample_id"`
		}
		Diagnostics []struct {
			Kind, Status, Path string
			Model              string `json:"model_id"`
			Sample             string `json:"sample_id"`
		}
	}
	raw, err := os.ReadFile(manifestFile)
	if err != nil || json.Unmarshal(raw, &manifest) != nil || manifest.ID != id ||
		(manifest.Schema != "nib.run.v1" && manifest.Schema != "nib.run.v2") {
		return nil
	}
	seen := make(map[[2]string]bool)
	var products []mapProduct
	for i := len(manifest.Diagnostics) - 1; i >= 0; i-- {
		attempt := manifest.Diagnostics[i]
		if attempt.Kind != "visualization" || (attempt.Status != "succeeded" && attempt.Status != "partial") {
			continue
		}
		sample := attempt.Sample
		if sample == "" {
			sample = manifest.Sample.ID
		}
		key := [2]string{attempt.Model, sample}
		if seen[key] || attempt.Model == "" {
			continue
		}
		forecast := attempt.Path + "/viewer.json"
		if _, ok := mapProductPath(root, forecast); !ok {
			continue
		}
		base := "/v1/runs/" + id + "/map-data/"
		name := manifest.ModelNames[attempt.Model]
		if name == "" {
			name = attempt.Model
		}
		product := mapProduct{RunID: id, ModelID: attempt.Model, Model: name, Sample: sample, Forecast: base + forecast}
		observed := attempt.Path + "/observed/viewer.json"
		if _, ok := mapProductPath(root, observed); ok {
			product.Observation = base + observed
		}
		seen[key] = true
		products = append(products, product)
	}
	return products
}

func (s *Server) handleMapProducts(w http.ResponseWriter, r *http.Request) {
	runs, err := filepath.EvalSymlinks(s.currentConfig().Paths.Runs)
	if err != nil {
		if os.IsNotExist(err) {
			writeJSON(w, 200, []mapProduct{})
		} else {
			runtimeError(w, 500, err)
		}
		return
	}
	// Overview requests a single forecast. Do not start a viewer for another run.
	if id := r.URL.Query().Get("overview_run"); id != "" {
		if !idPattern.MatchString(id) || r.URL.Query().Get("model") == "" {
			runtimeError(w, 400, fmt.Errorf("invalid overview selection"))
			return
		}
		for _, product := range mapProducts(runs, id) {
			if product.ModelID != r.URL.Query().Get("model") || product.Sample != r.URL.Query().Get("sample") {
				continue
			}
			if err := s.ensureDiagnosticsViewer(id, false); err != nil {
				runtimeError(w, 503, err)
				return
			}
			writeJSON(w, 200, []mapProduct{product})
			return
		}
		writeJSON(w, 200, []mapProduct{})
		return
	}
	entries, err := os.ReadDir(runs)
	if err != nil {
		runtimeError(w, 500, err)
		return
	}
	products := []mapProduct{}
	selected := r.URL.Query().Get("basemap_run")
	basemapRun := ""
	for i := len(entries) - 1; i >= 0; i-- {
		entry := entries[i]
		if !entry.IsDir() || !idPattern.MatchString(entry.Name()) {
			continue
		}
		found := mapProducts(runs, entry.Name())
		if len(found) > 0 && (basemapRun == "" || entry.Name() == selected) {
			basemapRun = entry.Name()
		}
		products = append(products, found...)
	}
	// The shared terrain and boundaries continue to use the existing diagnostics
	// viewer. Forecast files are addressed by run so switching runs cannot mix grids.
	if selected != "" && basemapRun != "" {
		if err := s.ensureDiagnosticsViewer(basemapRun, false); err != nil {
			runtimeError(w, 503, err)
			return
		}
	}
	writeJSON(w, 200, products)
}

func (s *Server) handleMapProductFile(w http.ResponseWriter, r *http.Request) {
	id, relative := r.PathValue("id"), r.PathValue("file")
	if !idPattern.MatchString(id) || relative != path.Clean(relative) || strings.Contains(relative, "\\") {
		http.NotFound(w, r)
		return
	}
	runs, err := filepath.EvalSymlinks(s.currentConfig().Paths.Runs)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	file, ok := mapProductPath(filepath.Join(runs, id), relative)
	if !ok {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeFile(w, r, file)
}
