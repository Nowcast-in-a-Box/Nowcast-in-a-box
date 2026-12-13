package handler

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestComparisonIndexesSavedAttemptsAndRestrictsRangeFiles(t *testing.T) {
	const runID = "20260701T010000Z-a"
	cfg := DefaultConfig()
	cfg.Paths.Runs, _ = filepath.EvalSymlinks(t.TempDir())
	root := filepath.Join(cfg.Paths.Runs, runID)
	write := func(relative, content string) {
		t.Helper()
		file := filepath.Join(root, relative)
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	const original = "samples/000/diagnostics/visualization/first"
	const latest = "samples/000/diagnostics/visualization/retry"
	write("manifest.json", `{
		"id":"20260701T010000Z-a","schema":"nib.run.v2","model_names":{"one":"Model One"},
		"diagnostics":[
			{"kind":"visualization","status":"succeeded","model_id":"one","sample_id":"case-a","path":"`+original+`"},
			{"kind":"visualization","status":"succeeded","model_id":"one","sample_id":"case-a","path":"`+latest+`"},
			{"kind":"visualization","status":"failed","model_id":"one","sample_id":"case-a","path":"diagnostics/visualization/bad"}
		]
	}`)
	write(original+"/viewer.json", "{}")
	write(latest+"/viewer.json", "{}")
	write(latest+"/observed/viewer.json", "{}")
	write(latest+"/observed/weather/frame-0001.tif", "0123456789")
	write("order.yaml", "private")
	products := mapProducts(cfg.Paths.Runs, runID)
	if len(products) != 1 || products[0].ModelID != "one" || products[0].Model != "Model One" ||
		!strings.HasSuffix(products[0].Forecast, latest+"/viewer.json") ||
		!strings.HasSuffix(products[0].Observation, latest+"/observed/viewer.json") {
		t.Fatalf("unexpected comparison index: %+v", products)
	}
	if err := os.Symlink(filepath.Join(root, "order.yaml"), filepath.Join(root, latest, "observed/weather/frame-0002.tif")); err != nil {
		t.Fatal(err)
	}
	s := &Server{Config: cfg}
	for _, q := range []string{"model=other&sample=case-a", "model=one&sample=other"} {
		out := httptest.NewRecorder()
		s.handleMapProducts(out, httptest.NewRequest("GET", "/v1/map-products?overview_run="+runID+"&"+q, nil))
		if out.Code != 200 || strings.TrimSpace(out.Body.String()) != "[]" {
			t.Fatalf("unrelated forecast returned: %s", out.Body.String())
		}
	}
	for _, item := range []struct {
		file   string
		status int
	}{
		{latest + "/observed/weather/frame-0001.tif", 206},
		{latest + "/observed/weather/frame-0002.tif", 404},
		{"order.yaml", 404},
		{"../other/order.yaml", 404},
	} {
		req := httptest.NewRequest("GET", "/v1/runs/"+runID+"/map-data/"+item.file, nil)
		req.SetPathValue("id", runID)
		req.SetPathValue("file", item.file)
		req.Header.Set("Range", "bytes=1-3")
		out := httptest.NewRecorder()
		s.handleMapProductFile(out, req)
		if out.Code != item.status || (item.status == 206 && out.Body.String() != "123") {
			t.Fatalf("file %s: expected %d, got %d %s", item.file, item.status, out.Code, out.Body.String())
		}
	}
}
