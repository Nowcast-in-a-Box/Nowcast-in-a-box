package handler_test

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Nowcast-in-a-Box/Nowcast-in-a-box/handler"
)

type cmaSampleRunner struct{ calls *[][]string }

func (runner cmaSampleRunner) Run(_ context.Context, args ...string) (int, []byte, error) {
	*runner.calls = append(*runner.calls, args)
	return 0, []byte(`{"data_id":"cma_radar","samples":[],"total":0}`), nil
}

func TestCMASamplesUseControlledReadOnlyDirectory(t *testing.T) {
	cfg := testConfig(t)
	cfg.Runtime.Token = "test-token"
	writeCmaData(t, &cfg)
	server := handler.NewServer(cfg)
	calls := [][]string{}
	server.Runner = cmaSampleRunner{&calls}
	req := httptest.NewRequest("GET", "http://127.0.0.1/v1/datasets/cma_radar/samples?limit=20&day=20260702", nil)
	req.Header.Set("Authorization", "Bearer test-token")
	response := httptest.NewRecorder()
	server.Routes().ServeHTTP(response, req)
	if response.Code != 200 {
		t.Fatal(response.Code, response.Body.String())
	}
	if len(calls) != 2 || strings.Join(calls[0], " ") != "image inspect nib-reader-cma-radar:local-v1" {
		t.Fatal(calls)
	}
	args := strings.Join(calls[1], " ")
	if !strings.Contains(args, "--pull never") || !strings.Contains(args, "--dataset cma_radar") || !strings.Contains(args, "--day 20260702") || !strings.Contains(args, ":/inputs/data:ro") || strings.Contains(args, "CATALOG.csv") || strings.Contains(args, "data.h5") {
		t.Fatal(args)
	}
	req = httptest.NewRequest("GET", "http://127.0.0.1/v1/datasets/sevir/samples", nil)
	req.Header.Set("Authorization", "Bearer test-token")
	response = httptest.NewRecorder()
	server.Routes().ServeHTTP(response, req)
	if response.Code != 409 || len(calls) != 2 {
		t.Fatal(response.Code, calls)
	}
}

type coldSampleReader struct{ calls *[]string }

func (runner coldSampleReader) Run(_ context.Context, args ...string) (int, []byte, error) {
	call := strings.Join(args, " ")
	*runner.calls = append(*runner.calls, call)
	switch args[0] {
	case "image":
		return 1, nil, nil
	case "info", "pull", "tag":
		return 0, nil, nil
	case "run":
		for _, previous := range *runner.calls {
			if previous == "tag registry.example/nib/nib-reader-cma-radar:local-v1 nib-reader-cma-radar:local-v1" {
				return 0, []byte(`{"days":["20260701"],"samples":[]}`), nil
			}
		}
	}
	return 1, []byte("reader image is not available"), nil
}

func TestCMASamplesPrepareMissingReaderBeforeListing(t *testing.T) {
	cfg := testConfig(t)
	cfg.Runtime.Token = "test-token"
	cfg.Runtime.ImageRegistry = "registry.example/nib"
	writeCmaData(t, &cfg)
	server := handler.NewServer(cfg)
	var calls []string
	server.Runner = coldSampleReader{&calls}
	req := httptest.NewRequest("GET", "/v1/datasets/cma_radar/samples?limit=1", nil)
	req.Host = "127.0.0.1"
	req.Header.Set("Authorization", "Bearer test-token")
	response := httptest.NewRecorder()
	server.Routes().ServeHTTP(response, req)
	if response.Code != 200 || !strings.Contains(response.Body.String(), "20260701") {
		t.Fatalf("listing did not prepare its reader: %d %s; Docker calls %v", response.Code, response.Body, calls)
	}
}
