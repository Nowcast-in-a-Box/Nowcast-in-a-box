package handler

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestDiagnosticsProxyUsesTheConfiguredLoopbackAddress(t *testing.T) {
	viewer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/visualization" {
			t.Errorf("path=%q", r.URL.Path)
		}
		_, _ = io.WriteString(w, "viewer")
	}))
	defer viewer.Close()

	host, portText, err := net.SplitHostPort(viewer.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}
	server := &Server{Config: Config{Diagnostics: Addr{Host: host, Port: port}}}
	request := httptest.NewRequest(http.MethodGet, "http://127.0.0.1/visualization", nil)
	response := httptest.NewRecorder()
	server.diagnosticsProxy().ServeHTTP(response, request)
	if response.Code != http.StatusOK || response.Body.String() != "viewer" {
		t.Fatalf("status=%d body=%q", response.Code, response.Body.String())
	}
}

type recordingRunner struct {
	calls [][]string
}

func (r *recordingRunner) Run(_ context.Context, args ...string) (int, []byte, error) {
	r.calls = append(r.calls, append([]string(nil), args...))
	return 0, []byte("container-id\n"), nil
}

func TestDiagnosticsViewerStartsOnceFromTheConfiguredPort(t *testing.T) {
	viewer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"ok":true}`)
	}))
	defer viewer.Close()
	host, portText, err := net.SplitHostPort(viewer.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}
	runs := t.TempDir()
	runID := "run-one"
	if err := os.MkdirAll(filepath.Join(runs, runID), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(runs, runID, "manifest.json"), []byte(`{"diagnostics":[]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	runner := &recordingRunner{}
	server := &Server{
		Config: Config{
			Paths:       Paths{Runs: runs},
			Diagnostics: Addr{Host: host, Port: port},
		},
		Runner: runner,
		Resources: &Resources{
			Diagnostics: &DiagnosticsResource{Container: ResourceContainer{Image: "nib-diagnostics:test"}},
		},
	}
	if err := server.ensureDiagnosticsViewer(runID, true); err != nil {
		t.Fatal(err)
	}
	if len(runner.calls) != 2 {
		t.Fatalf("calls=%d", len(runner.calls))
	}
	joined := strings.Join(runner.calls[1], " ")
	for _, want := range []string{"--entrypoint python", "--port " + portText, "-p " + net.JoinHostPort(host, portText) + ":" + portText, "diagnostics.diagnostics_server"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("missing %q in %s", want, joined)
		}
	}
	server.stopDiagnosticsViewer()
	if len(runner.calls) != 3 || !strings.Contains(strings.Join(runner.calls[2], " "), "rm -f") {
		t.Fatalf("stop calls=%v", runner.calls)
	}
}

func TestDesktopReportFrameOnlyPermitsSameOriginForEmbeddedReport(t *testing.T) {
	policy := "script-src 'self'; frame-ancestors 'none'"
	for _, tc := range []struct {
		path           string
		wantSameOrigin bool
	}{
		{"/v1/runs/run-one/files/diagnostics/report/report-one/index.html?embed=desktop", true},
		{"/v1/runs/run-one/files/diagnostics/report/report-one/index.html", false},
		{"/visualization?embed=desktop", false},
		{"/v1/runs/run-one/files/diagnostics/report/report-one/other.html?embed=desktop", false},
	} {
		response := &http.Response{
			StatusCode: http.StatusOK,
			Request:    httptest.NewRequest(http.MethodGet, tc.path, nil),
			Header:     http.Header{},
		}
		response.Header.Set("Content-Type", "text/html; charset=utf-8")
		response.Header.Set("Content-Security-Policy", policy)
		if err := allowDesktopReportFrame(response); err != nil {
			t.Fatal(err)
		}
		got := response.Header.Get("Content-Security-Policy")
		if !strings.Contains(got, "script-src 'self'") || strings.Contains(got, "frame-ancestors 'self'") != tc.wantSameOrigin {
			t.Fatalf("%s produced %q", tc.path, got)
		}
	}
}

func TestViewerRecoveryRequiresMatchingInstallation(t *testing.T) {
	cfg := Config{Paths: Paths{Runs: "/local/runs"}, Diagnostics: Addr{Host: "127.0.0.1", Port: 8767}}
	var v viewerInfo
	v.ID = strings.Repeat("a", 64)
	v.Name = "/nib-diagnostics-result-run-one"
	v.Config.Image = "diagnostics:test"
	v.State.Running = true
	v.HostConfig.AutoRemove = true
	v.Path = "python"
	v.Args = []string{"-m", "diagnostics.diagnostics_server", "--run", "/run", "--port", "8767"}
	v.Mounts = []struct{ Type, Source, Destination string }{{"bind", "/local/runs/run_one", "/run"}}
	v.NetworkSettings.Ports = map[string][]struct{ HostIP, HostPort string }{"8767/tcp": {{"127.0.0.1", "8767"}}}
	if !v.matches(cfg, v.Config.Image) {
		t.Fatal("expected a recoverable viewer")
	}
	for _, edit := range []func(*viewerInfo){
		func(x *viewerInfo) { x.Name = "/other" },
		func(x *viewerInfo) { x.Config.Image = "other" },
		func(x *viewerInfo) { x.HostConfig.AutoRemove = false },
		func(x *viewerInfo) { x.State.Running = false },
		func(x *viewerInfo) { x.Path = "other" },
		func(x *viewerInfo) { x.NetworkSettings.Ports = nil },
		func(x *viewerInfo) { x.Mounts = nil },
	} {
		other := v
		edit(&other)
		if other.matches(cfg, v.Config.Image) {
			t.Fatal("accepted foreign viewer")
		}
	}
	v.Mounts[0].Source = "/other/runs/run_one"
	if v.matches(cfg, v.Config.Image) {
		t.Fatal("accepted foreign run directory")
	}
}
