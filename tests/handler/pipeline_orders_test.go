package handler_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Nowcast-in-a-Box/Nowcast-in-a-box/handler"
)

func pipelineFixture() handler.Order {
	order := orderFixture()
	order.SchemaVersion = "nib.pipeline.v1"
	order.EventID, order.SampleStarts = "", []string{}
	return order
}

func TestPipelineSavedLifecycle(t *testing.T) {
	server := handler.NewServer(consoleConfig(t))
	server.Runner = forbiddenOrderRunner{t}
	order := pipelineFixture()
	out, validated := triggerDo(t, server, "POST", "/v1/orders/validate", map[string]any{"order": order})
	if out.Code != 200 {
		t.Fatal(out.Body.String())
	}
	out, saved := triggerDo(t, server, "POST", "/v1/orders", map[string]any{"yaml": validated["yaml"]})
	if out.Code != 201 || saved["revision"] != validated["revision"] {
		t.Fatal(out.Body.String())
	}
	revision := saved["revision"].(string)
	path := "/v1/orders/" + order.OrderID
	out, listing := triggerDo(t, server, "GET", "/v1/orders", nil)
	if out.Code != 200 {
		t.Fatal(out.Body.String())
	}
	summary := listing["orders"].([]any)[0].(map[string]any)
	if summary["source"] != "saved" || summary["samples"] != float64(0) || summary["revision"] != revision || summary["read_only"] != false {
		t.Fatalf("summary: %#v", summary)
	}
	out, detail := triggerDo(t, server, "GET", path, nil)
	if out.Code != 200 || detail["yaml"] != saved["yaml"] || detail["revision"] != revision {
		t.Fatal(out.Body.String())
	}
	out, _ = triggerDo(t, server, "GET", path+"?download=1", nil)
	if out.Code != 200 || out.Body.String() != orderYAML(t, order) {
		t.Fatal(out.Body.String())
	}
	order.Models = []string{"nowcastnet"}
	out, updated := triggerDo(t, server, "PATCH", path, map[string]any{"order": order, "revision": revision})
	if out.Code != 200 || updated["revision"] == revision {
		t.Fatal(out.Body.String())
	}
	out, _ = triggerDo(t, server, "PATCH", path, map[string]any{"order": order, "revision": revision})
	if out.Code != 409 {
		t.Fatal(out.Code, out.Body.String())
	}
	out, _ = triggerDo(t, server, "POST", path+"/runs", map[string]any{"revision": revision})
	if out.Code != 409 {
		t.Fatal(out.Code, out.Body.String())
	}
	out, _ = triggerDo(t, server, "POST", "/v1/triggers", map[string]any{"kind": "new_data", "package_id": order.OrderID})
	if out.Code != 422 || !strings.Contains(out.Body.String(), "schema_version") {
		t.Fatal(out.Code, out.Body.String())
	}
}

func TestPipelineValidationBoundaries(t *testing.T) {
	server := handler.NewServer(consoleConfig(t))
	server.Runner = forbiddenOrderRunner{t}
	for _, path := range []string{"/v1/jobs", "/v1/preflight"} {
		for _, body := range []any{map[string]any{"order": pipelineFixture()}, map[string]any{"yaml": orderYAML(t, pipelineFixture())}} {
			out, _ := triggerDo(t, server, "POST", path, body)
			if out.Code != 422 || !strings.Contains(out.Body.String(), "schema_version") {
				t.Fatalf("%s: %d %s", path, out.Code, out.Body.String())
			}
		}
	}
	for _, change := range []func(*handler.Order){
		func(o *handler.Order) { o.SchemaVersion = "nib.order.v1" }, func(o *handler.Order) { o.EventID = "S1" }, func(o *handler.Order) { o.SampleStarts = orderFixture().SampleStarts }, func(o *handler.Order) { o.Models = []string{"missing"} },
	} {
		order := pipelineFixture()
		change(&order)
		out, _ := triggerDo(t, server, "POST", "/v1/orders", map[string]any{"order": order})
		if out.Code != 422 {
			t.Fatal(out.Code, out.Body.String())
		}
	}
}

func TestPipelineRunFreezesOverrides(t *testing.T) {
	cfg := consoleConfig(t)
	server := handler.NewServer(cfg)
	writeExecutionWeights(t, server)
	server.Runner = &runtimeRunner{root: cfg.Paths.Runs}
	for _, savedOrder := range []handler.Order{pipelineFixture(), orderFixture()} {
		savedOrder.OrderID += "-" + strings.Split(savedOrder.SchemaVersion, ".")[1]
		out, saved := triggerDo(t, server, "POST", "/v1/orders", map[string]any{"order": savedOrder})
		if out.Code != 201 {
			t.Fatal(out.Body.String())
		}
		path := "/v1/orders/" + savedOrder.OrderID
		if savedOrder.SchemaVersion == "nib.pipeline.v1" {
			for _, overrides := range []any{nil, map[string]any{"event_id": "S1"}, map[string]any{"sample_starts": orderFixture().SampleStarts}} {
				out, _ := triggerDo(t, server, "POST", path+"/runs", overrides)
				if out.Code != 422 {
					t.Fatal(out.Code, out.Body.String())
				}
			}
		}
		stamp := "2017-06-27T00:40:00Z"
		out, submitted := triggerDo(t, server, "POST", path+"/runs", map[string]any{"revision": saved["revision"], "event_id": "S710140", "sample_starts": []string{stamp}})
		if out.Code != 202 {
			t.Fatal(out.Code, out.Body.String())
		}
		job := waitJob(t, server, submitted["id"].(string), "succeeded")
		raw, err := os.ReadFile(filepath.Join(cfg.Paths.Runs, job.ID, "order.yaml"))
		if err != nil {
			t.Fatal(err)
		}
		frozen, effective, err := handler.ParseOrder(raw, server.Resources, 32)
		if err != nil || frozen.EventID != "S710140" || len(frozen.SampleStarts) != 1 || frozen.SampleStarts[0] != stamp || job.Request.OrderRevision != saved["revision"] || job.Request.PackageSHA256 != effective.OrderRevision || job.Request.PackageSHA256 == job.Request.OrderRevision {
			t.Fatalf("snapshot: %s\nrequest: %+v (%v)", raw, job.Request, err)
		}
		out, detail := triggerDo(t, server, "GET", path, nil)
		if out.Code != 200 || detail["yaml"] != saved["yaml"] || detail["revision"] != saved["revision"] {
			t.Fatal(out.Body.String())
		}
	}
}
