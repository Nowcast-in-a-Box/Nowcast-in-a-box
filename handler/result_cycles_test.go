package handler

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestResultCyclesSelectLatestAvailableIssueTime(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	write := func(name, content string) {
		t.Helper()
		file := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	const two = `{"sample_id":"late","init_time":"2026-07-01T01:36:00Z"}`
	const one = `{"sample_id":"early","init_time":"2026-07-01T00:30:00Z"}`
	write("20261220T000000Z-new/manifest.json", `{"id":"20261220T000000Z-new","schema":"nib.run.v2",
		"sample":`+one+`,"forecasts":{"model":{}},"observations":{"target":{}},"diagnostics":[{"kind":"visualization","status":"succeeded","path":"diagnostics/visualization/new","model_id":"model"}]}`)
	write("20261220T000000Z-new/diagnostics/visualization/new/viewer.json", "{}")
	write("20261120T000000Z-old/manifest.json", `{"id":"20261120T000000Z-old","schema":"nib.run.v2",
		"samples":[`+one+`,`+two+`],"diagnostics":[
			{"kind":"visualization","status":"succeeded","path":"samples/001/diagnostics/visualization/old","sample_id":"late","model_id":"model"},
			{"kind":"verification","status":"succeeded","path":"diagnostics/verification/old"}
		]}`)
	write("20261120T000000Z-old/samples/001/diagnostics/visualization/old/viewer.json", "{}")
	write("20261120T000000Z-old/diagnostics/verification/old/provenance.json", `{"samples":[`+one+`,`+two+`]}`)
	write("20261120T000000Z-old/diagnostics/verification/old/verify.sqlite", "")
	maps, err := resultCycles(root, "map", false)
	if err != nil || len(maps) != 2 || maps[0].SampleID != "late" || maps[1].RunID != "20261220T000000Z-new" {
		t.Fatalf("map result cycles: %+v, %v", maps, err)
	}
	metrics, err := resultCycles(root, "metrics", false)
	if err != nil || len(metrics) != 2 || metrics[0].SampleID != "late" ||
		metrics[1].SampleID != "early" || !metrics[0].InitTime.Equal(time.Date(2026, 7, 1, 1, 36, 0, 0, time.UTC)) {
		t.Fatalf("verification result cycles: %+v, %v", metrics, err)
	}
	pending, err := resultCycles(root, "metrics", true)
	if err != nil || len(pending) != 3 || !pending[0].HasMetrics || pending[1].HasMetrics || !pending[2].HasMetrics {
		t.Fatalf("verification cycles including unscored forecasts: %+v, %v", pending, err)
	}

	write("20261221T000000Z-live/manifest.json", `{"id":"20261221T000000Z-live","schema":"nib.run.v2","sample":{"sample_id":"live","init_time":"2026-07-02T00:00:00Z"},"forecasts":{"model":{}},"observations":{"context":{},"target":null}}`)
	pending, err = resultCycles(root, "metrics", true)
	if err != nil || len(pending) != 4 || !pending[0].Waiting || pending[0].HasMetrics || pending[0].SampleID != "live" {
		t.Fatalf("waiting cycle: %+v, %v", pending, err)
	}
	metrics, err = resultCycles(root, "metrics", false)
	if err != nil || len(metrics) != 2 {
		t.Fatalf("waiting forecast leaked into scored cycles: %+v, %v", metrics, err)
	}
}
