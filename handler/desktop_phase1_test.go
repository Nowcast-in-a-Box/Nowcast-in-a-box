package handler

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestDesktopLatestForecastUsesValidTimeAndIncludesBatchSamples(t *testing.T) {
	cfg := DefaultConfig()
	cfg.Paths.Runs = t.TempDir()
	write := func(file, manifest string) {
		t.Helper()
		path := filepath.Join(cfg.Paths.Runs, file)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(manifest), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("20260601T000000Z-old/manifest.json", `{
		"schema":"nib.run.v2","id":"20260601T000000Z-old",
		"samples":[{"path":"samples/000"}],
		"forecasts":{"nowcastnet":{"times":["2026-06-01T00:30:00Z"]}}
	}`)
	write("20260601T000000Z-old/samples/000/manifest.json", `{
		"schema":"nib.run.v2","forecasts":{"nowcastnet":{"times":["2026-06-01T06:30:00Z"]}}
	}`)
	write("20260602T000000Z-new/manifest.json", `{
		"schema":"nib.run.v1","id":"20260602T000000Z-new",
		"forecasts":{"other":{"times":["2026-06-01T01:00:00Z"]}}
	}`)
	s := &Server{Config: cfg}
	record := httptest.NewRecorder()
	s.handleDashboard(record, httptest.NewRequest("GET", "/v1/dashboard?products=1", nil))
	var response struct {
		Latest *latestProduct `json:"latest_product"`
		Newest *latestProduct `json:"latest_run_product"`
	}
	if err := json.Unmarshal(record.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if newest := response.Newest; newest == nil || newest.RunID != "20260602T000000Z-new" || newest.Model != "other" {
		t.Fatalf("incorrect most recent run: %+v", newest)
	}
	if result := response.Latest; result == nil || result.RunID != "20260601T000000Z-old" ||
		result.Model != "nowcastnet" || result.ValidTime.Hour() != 6 {
		t.Fatalf("unexpected latest product: %+v", result)
	}
	record = httptest.NewRecorder()
	s.handleDashboard(record, httptest.NewRequest("GET", "/v1/dashboard", nil))
	fields := map[string]json.RawMessage{}
	if err := json.Unmarshal(record.Body.Bytes(), &fields); err != nil {
		t.Fatal(err)
	}
	if _, exists := fields["latest_product"]; exists {
		t.Fatal("updated dashboard changed the default Web response")
	}
}

func TestDesktopRunFiltersKeepPaginationAndLegacyManifests(t *testing.T) {
	cfg := DefaultConfig()
	cfg.Paths.Runs = t.TempDir()
	const older = "20260601T000000Z-old"
	const recent = "20260602T000000Z-new"
	for id, metadata := range map[string]string{
		older:  `"schema":"nib.run.v1","status":"partial","forecasts":{"nowcastnet":{}}`,
		recent: `"schema":"nib.run.v2","status":"succeeded","forecasts":{"pysteps_lk":{}}`,
	} {
		dir := filepath.Join(cfg.Paths.Runs, id)
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(`{"id":"`+id+`",`+metadata+`}`), 0600); err != nil {
			t.Fatal(err)
		}
	}
	s := &Server{Config: cfg}
	for _, tc := range []struct {
		query, first string
		code, total  int
	}{
		{"?limit=1", recent, 200, 2},
		{"?limit=1&status=partial&model=nowcastnet&from=2026-06-01&through=2026-06-01", older, 200, 1},
		{"?model=nowcastnet&from=2026-06-02", "", 200, 0},
		{"?through=not-a-date", "", 400, 0},
	} {
		record := httptest.NewRecorder()
		s.handleRuns(record, httptest.NewRequest("GET", "/v1/runs"+tc.query+"&summary=1", nil))
		var response struct {
			Total  int
			Counts map[string]int
			Runs   []struct{ ID string }
		}
		if err := json.Unmarshal(record.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		if response.Counts["partial"]+response.Counts["succeeded"] != tc.total || record.Code != tc.code || response.Total != tc.total ||
			(tc.first != "" && (len(response.Runs) != 1 || response.Runs[0].ID != tc.first)) {
			t.Fatalf("%s: %d %s", tc.query, record.Code, record.Body.String())
		}
	}
}
