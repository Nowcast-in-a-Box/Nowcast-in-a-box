package handler

import (
	"github.com/Nowcast-in-a-Box/Nowcast-in-a-box/handler/internal/orders"

	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"
)

func (s *Server) runManifest(id string) (map[string]any, error) {
	if !idPattern.MatchString(id) {
		return nil, fmt.Errorf("invalid run ID")
	}
	directory, err := filepath.EvalSymlinks(filepath.Join(s.Config.Paths.Runs, id))
	if err != nil {
		return nil, err
	}
	root, err := filepath.EvalSymlinks(s.Config.Paths.Runs)
	if err != nil {
		return nil, err
	}
	relative, err := filepath.Rel(root, directory)
	if err != nil || relative != id {
		return nil, fmt.Errorf("run escapes configured root")
	}
	raw, err := os.ReadFile(filepath.Join(directory, "manifest.json"))
	var manifest map[string]any
	if err == nil {
		if json.Unmarshal(raw, &manifest) != nil || (manifest["schema"] != "nib.run.v1" && manifest["schema"] != "nib.run.v2") || manifest["id"] != id {
			return nil, fmt.Errorf("invalid run manifest")
		}
	} else if os.IsNotExist(err) {
		manifest = map[string]any{"id": id, "manifest": nil}
	} else {
		return nil, err
	}
	if raw, err := os.ReadFile(filepath.Join(directory, "job.json")); err == nil {
		var job Job
		if json.Unmarshal(raw, &job) != nil || job.ID != id {
			return nil, fmt.Errorf("invalid recorded job")
		}
		s.jobsMu.Lock()
		_, live := s.jobs[id]
		s.jobsMu.Unlock()
		if !live && (job.Status == "running" || job.Status == "queued") {
			job.Status = "interrupted"
			job.Error = "handler restarted before this job completed"
		}
		manifest["job"] = job
		manifest["status"] = job.Status
		if job.Request.OrderRevision != "" {
			manifest["revision"] = job.Request.OrderRevision
			manifest["execution_hash"] = job.Request.PackageSHA256
		}
	} else if manifest["schema"] == nil {
		return nil, fmt.Errorf("run not found")
	}
	latest, _ := os.ReadFile(filepath.Join(directory, "logs", "latest-diagnostics.json"))
	var reference DiagnosticOperation
	if json.Unmarshal(latest, &reference) != nil {
		// Older records had no pointer: use filesystem creation order, never random IDs.
		files, _ := filepath.Glob(filepath.Join(directory, "logs", "diagnostics-*", "status.json"))
		var newest time.Time
		for _, file := range files {
			if info, err := os.Stat(file); err == nil && info.ModTime().After(newest) {
				newest = info.ModTime()
				raw, _ := os.ReadFile(file)
				_ = json.Unmarshal(raw, &reference)
			}
		}
	}
	if idPattern.MatchString(reference.ID) {
		raw, err := os.ReadFile(filepath.Join(directory, "logs", "diagnostics-"+reference.ID, "status.json"))
		var operation DiagnosticOperation
		if err == nil && json.Unmarshal(raw, &operation) == nil && operation.RunID == id {
			job, _ := manifest["job"].(Job)
			if job.DiagnosticOperationID != "" || job.CreatedAt.IsZero() || !job.CreatedAt.After(operation.CreatedAt) {
				if (operation.Status == "running" || operation.Status == "queued") && operation.InstanceID != s.instanceID {
					operation.Status, operation.Error = "interrupted", "Handler restarted before diagnostics completed; verify stopped containers before retrying from saved Forecasts"
				}
				manifest["operation"] = operation
			}
		}
	}
	if raw, err := os.ReadFile(filepath.Join(directory, "order.yaml")); err == nil {
		if order, err := orders.Decode(raw); err == nil {
			manifest["order"] = order
		}
	}
	operations := []DiagnosticOperation{}
	files, _ := filepath.Glob(filepath.Join(directory, "logs", "diagnostics-*", "status.json"))
	for _, file := range files {
		raw, err := os.ReadFile(file)
		var operation DiagnosticOperation
		if err != nil || json.Unmarshal(raw, &operation) != nil || operation.RunID != id || !idPattern.MatchString(operation.ID) {
			continue
		}
		if (operation.Status == "running" || operation.Status == "queued") && operation.InstanceID != s.instanceID {
			operation.Status = "interrupted"
		}
		operations = append(operations, operation)
	}
	sort.Slice(operations, func(i, j int) bool { return operations[i].CreatedAt.Before(operations[j].CreatedAt) })
	manifest["operations"] = operations
	manifest["diagnostics_status"] = "not_requested"
	if operation, ok := manifest["operation"].(DiagnosticOperation); ok {
		manifest["diagnostics_status"] = operation.Status
	}
	manifest["inference_status"] = manifest["status"]
	if job, ok := manifest["job"].(Job); ok {
		forecasts, _ := manifest["forecasts"].(map[string]any)
		complete := len(job.Request.Models) > 0
		for _, model := range job.Request.Models {
			complete = complete && forecasts[model] != nil
		}
		if complete && (job.Stage == "diagnostics" || job.Stage == "finished") {
			manifest["inference_status"] = "succeeded"
			if failures, ok := manifest["failed_samples"].([]any); ok && len(failures) > 0 {
				manifest["inference_status"] = "partial"
			}
		}
	}
	return manifest, nil
}

// latestProduct indexes the recorded UTC valid times, including each batch sample.
type latestProduct struct {
	Init   time.Time `json:"init_time"`
	First  time.Time `json:"first_time"`
	Sample string    `json:"sample_id"`
	Data   string    `json:"data_id"`
	Name   string    `json:"model_name"`

	RunID     string    `json:"run_id"`
	Model     string    `json:"model"`
	ValidTime time.Time `json:"valid_time"`
}

func (s *Server) latestForecast(entries []os.DirEntry) (*latestProduct, *latestProduct) {
	var latest, newest *latestProduct
	runs, err := filepath.Abs(s.Config.Paths.Runs)
	if err == nil {
		runs, err = filepath.EvalSymlinks(runs)
	}
	if err != nil {
		return nil, nil
	}
	for _, entry := range entries {
		id := entry.Name()
		if !entry.IsDir() || !idPattern.MatchString(id) {
			continue
		}
		root := filepath.Join(runs, id)
		type productManifest struct {
			Schema, ID string
			Sample     struct {
				ID   string    `json:"sample_id"`
				Init time.Time `json:"init_time"`
			}
			Data      struct{ ID string }
			Names     map[string]string `json:"model_names"`
			Forecasts map[string]struct{ Times []time.Time }
			Samples   []struct{ Path string }
		}
		read := func(file string) (m productManifest) {
			resolved, err := filepath.EvalSymlinks(file)
			if err != nil || resolved != file {
				return m
			}
			raw, err := os.ReadFile(file)
			if err != nil || json.Unmarshal(raw, &m) != nil || (m.Schema != "nib.run.v1" && m.Schema != "nib.run.v2") {
				return productManifest{}
			}
			return m
		}
		consider := func(m productManifest) {
			for model, forecast := range m.Forecasts {
				var first, last time.Time
				for _, valid := range forecast.Times {
					_, offset := valid.Zone()
					if valid.IsZero() || offset != 0 {
						continue
					}
					if first.IsZero() || valid.Before(first) {
						first = valid.UTC()
					}
					if valid.After(last) {
						last = valid.UTC()
					}
				}
				if last.IsZero() {
					continue
				}
				item := &latestProduct{RunID: id, Model: model, Name: m.Names[model], ValidTime: last, First: first, Init: m.Sample.Init.UTC(), Sample: m.Sample.ID, Data: m.Data.ID}
				if latest == nil || last.After(latest.ValidTime) || (last.Equal(latest.ValidTime) && (id > latest.RunID || (id == latest.RunID && model < latest.Model))) {
					latest = item
				}
				// Run IDs start with UTC creation time. Within a batch prefer the newest issue.
				if newest == nil || id > newest.RunID || (id == newest.RunID && (item.Init.After(newest.Init) ||
					(item.Init.Equal(newest.Init) && (last.After(newest.ValidTime) || (last.Equal(newest.ValidTime) && model < newest.Model))))) {
					newest = item
				}
			}
		}
		m := read(filepath.Join(root, "manifest.json"))
		if m.ID != id {
			continue
		}
		consider(m)
		for _, sample := range m.Samples {
			base := filepath.Base(sample.Path)
			if sample.Path == "samples/"+base && idPattern.MatchString(base) {
				consider(read(filepath.Join(root, sample.Path, "manifest.json")))
			}
		}
	}
	return latest, newest
}

// Dashboard reads live work independently of the bounded history preview.
func (s *Server) handleDashboard(w http.ResponseWriter, r *http.Request) {
	type row struct {
		ID      string `json:"id"`
		OrderID string `json:"order_id,omitempty"`
		Status  string `json:"status"`
	}
	active, recent := []row{}, []row{}
	live := map[string]bool{}
	s.jobsMu.Lock()
	for _, j := range s.jobs {
		if j.Status == "running" || j.Status == "queued" {
			active = append(active, row{j.ID, j.Request.OrderID, j.Status})
			live[j.ID] = true
		}
	}
	s.jobsMu.Unlock()
	sort.Slice(active, func(i, j int) bool { return active[i].ID > active[j].ID })
	entries, err := os.ReadDir(s.Config.Paths.Runs)
	if err != nil && !os.IsNotExist(err) {
		runtimeError(w, 500, err)
		return
	}
	// Run IDs start with UTC creation time. ReadDir already sorted the names.
	for i := len(entries) - 1; i >= 0 && len(recent) < 8; i-- {
		entry := entries[i]
		id := entry.Name()
		if !entry.IsDir() || !idPattern.MatchString(id) || live[id] {
			continue
		}
		var job struct {
			ID, Status string
			Request    struct {
				OrderID string `json:"order_id"`
			}
		}
		raw, err := os.ReadFile(filepath.Join(s.Config.Paths.Runs, id, "job.json"))
		if err != nil || json.Unmarshal(raw, &job) != nil || job.ID != id {
			continue
		}
		if job.Status == "queued" || job.Status == "running" {
			job.Status = "interrupted"
		}
		recent = append(recent, row{id, job.Request.OrderID, job.Status})
	}
	result := map[string]any{"active": active, "recent": recent}
	if r.URL.Query().Get("products") == "1" {
		result["latest_product"], result["latest_run_product"] = s.latestForecast(entries)
	}
	writeJSON(w, 200, result)
}
func (s *Server) handleRuns(w http.ResponseWriter, r *http.Request) {
	offset, limit, err := pagination(r)
	if err != nil {
		runtimeError(w, 400, err)
		return
	}
	query := r.URL.Query()
	orderID, status, model := query.Get("order_id"), query.Get("status"), query.Get("model")
	bounds := [2]time.Time{}
	for i, key := range []string{"from", "through"} {
		if value := query.Get(key); value != "" {
			bounds[i], err = time.Parse(time.DateOnly, value)
			if err != nil {
				runtimeError(w, 400, fmt.Errorf("%s must be a UTC date (YYYY-MM-DD)", key))
				return
			}
		}
	}
	if !bounds[0].IsZero() && !bounds[1].IsZero() && bounds[0].After(bounds[1]) {
		runtimeError(w, 400, fmt.Errorf("from must be on or before through"))
		return
	}
	entries, err := os.ReadDir(s.Config.Paths.Runs)
	if os.IsNotExist(err) {
		writeJSON(w, 200, map[string]any{"total": 0, "runs": []any{}})
		return
	}
	if err != nil {
		runtimeError(w, 500, err)
		return
	}
	ids := []string{}
	for _, entry := range entries {
		if entry.IsDir() && idPattern.MatchString(entry.Name()) {
			ids = append(ids, entry.Name())
		}
	}
	sort.Sort(sort.Reverse(sort.StringSlice(ids)))
	values := []map[string]any{}
	for _, id := range ids {
		manifest, err := s.runManifest(id)
		if err != nil {
			continue
		}
		if orderID != "" {
			job, ok := manifest["job"].(Job)
			if !ok || job.Request.OrderID != orderID {
				continue
			}
		}
		if status != "" && manifest["status"] != status {
			continue
		}
		job, _ := manifest["job"].(Job)
		if model != "" {
			forecasts, _ := manifest["forecasts"].(map[string]any)
			order, _ := manifest["order"].(orders.Order)
			if forecasts[model] == nil && !slices.Contains(job.Request.Models, model) && !slices.Contains(order.Models, model) {
				continue
			}
		}
		if !bounds[0].IsZero() || !bounds[1].IsZero() {
			created := job.CreatedAt
			stamp, _, _ := strings.Cut(id, "-")
			if created.IsZero() {
				created, _ = time.Parse("20060102T150405Z", stamp)
			}
			if created.IsZero() || (!bounds[0].IsZero() && created.Before(bounds[0])) ||
				(!bounds[1].IsZero() && !created.Before(bounds[1].AddDate(0, 0, 1))) {
				continue
			}
		}
		values = append(values, manifest)
	}
	total := len(values)
	if offset > total {
		offset = total
	}
	end := offset + limit
	if end > total {
		end = total
	}
	response := map[string]any{"total": total, "offset": offset, "limit": limit, "runs": values[offset:end]}
	if query.Get("summary") == "1" {
		counts := map[string]int{}
		for _, item := range values {
			state, _ := item["status"].(string)
			if state == "" {
				state = "unknown"
			}
			counts[state]++
		}
		response["counts"] = counts
	}
	writeJSON(w, 200, response)
}

func (s *Server) handleRun(w http.ResponseWriter, r *http.Request) {
	manifest, err := s.runManifest(r.PathValue("id"))
	if err != nil {
		runtimeError(w, 404, err)
		return
	}
	writeJSON(w, 200, manifest)
}
