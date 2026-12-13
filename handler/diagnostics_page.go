package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// The result page is one diagnostics container: Visualization and Metrics are
// served by the same process. The Handler owns its lifetime and proxies it on
// the existing result listener, so Hub's Open result URL does not change.
func (s *Server) handleDiagnosticsPage(w http.ResponseWriter, r *http.Request) {
	runID := r.PathValue("id")
	if runID == "" {
		s.diagnosticsViewerMu.Lock()
		runID = s.diagnosticsViewerRun
		s.diagnosticsViewerMu.Unlock()
	}
	if runID == "" {
		http.Error(w, "diagnostics result viewer is not started", http.StatusServiceUnavailable)
		return
	}
	if !idPattern.MatchString(runID) {
		http.Error(w, "invalid run id", http.StatusBadRequest)
		return
	}
	if r.PathValue("id") != "" {
		w.Header().Set("Cache-Control", "no-store")
	}
	if err := s.ensureDiagnosticsViewer(runID, r.PathValue("id") != ""); err != nil {
		http.Error(w, err.Error(), http.StatusServiceUnavailable)
		return
	}
	if r.URL.Query().Get("embed") == "desktop" && desktopReportPath(r.URL.Path) &&
		(r.URL.Query().Get("view") == "visualization" || r.URL.Query().Get("view") == "metrics") {
		s.serveDesktopDiagnostic(w, r)
		return
	}
	s.diagnosticsProxy().ServeHTTP(w, r)
}

func (s *Server) diagnosticsProxy() *httputil.ReverseProxy {
	target := &url.URL{
		Scheme: "http",
		Host:   net.JoinHostPort(s.currentConfig().Diagnostics.Host, strconv.Itoa(s.currentConfig().Diagnostics.Port)),
	}
	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.ModifyResponse = allowDesktopReportFrame
	proxy.ErrorHandler = func(w http.ResponseWriter, _ *http.Request, err error) {
		http.Error(w, "diagnostics result viewer is unavailable: "+err.Error(), http.StatusBadGateway)
	}
	return proxy
}

// Desktop embeds only the diagnostics shell, and only from the Handler's own
// origin. Ordinary report links and every other diagnostics asset keep their policy.
func allowDesktopReportFrame(response *http.Response) error {
	if response.Request == nil {
		return nil
	}
	if response.StatusCode != http.StatusOK || response.Request.URL.Query().Get("embed") != "desktop" ||
		!desktopReportPath(response.Request.URL.Path) ||
		!strings.HasPrefix(response.Header.Get("Content-Type"), "text/html") {
		return nil
	}
	policies := response.Header.Values("Content-Security-Policy")
	response.Header.Del("Content-Security-Policy")
	for _, policy := range policies {
		directives := strings.Split(policy, ";")
		for i, directive := range directives {
			if strings.TrimSpace(directive) == "frame-ancestors 'none'" {
				directives[i] = " frame-ancestors 'self'"
			}
		}
		response.Header.Add("Content-Security-Policy", strings.Join(directives, ";"))
	}
	// An additional policy limits parent origins even if an older viewer omits a CSP.
	response.Header.Add("Content-Security-Policy", "frame-ancestors 'self'")
	return nil
}

func desktopReportPath(value string) bool {
	path := strings.Split(strings.TrimPrefix(value, "/"), "/")
	return len(path) == 8 && path[0] == "v1" && path[1] == "runs" && idPattern.MatchString(path[2]) &&
		path[3] == "files" && path[4] == "diagnostics" && path[5] == "report" &&
		idPattern.MatchString(path[6]) && path[7] == "index.html"
}

func (s *Server) diagnosticAsset(name string) string {
	return filepath.Join(s.currentConfig().Paths.Resources, "diagnostics", "verification", "nib_verify", "server", "static", name)
}

func (s *Server) serveDesktopDiagnostic(w http.ResponseWriter, _ *http.Request) {
	data, err := os.ReadFile(s.diagnosticAsset("index.html"))
	if err != nil {
		http.Error(w, "Desktop diagnostics files are unavailable.", http.StatusServiceUnavailable)
		return
	}
	page := strings.Replace(string(data), "/static/app.js", "/console/diagnostics-app.js", 1)
	page = strings.Replace(page, "/static/style.css", "/console/diagnostics-style.css", 1)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; worker-src 'self' blob:; base-uri 'none'; frame-ancestors 'self'")
	_, _ = w.Write([]byte(page))
}

func (s *Server) diagnosticsViewerAlive() bool {
	ctx, cancel := context.WithTimeout(s.serviceContext(), 5*time.Second)
	defer cancel()
	code, out, err := s.docker(ctx, "container", "inspect", "--format", "{{.State.Running}}", s.diagnosticsViewerContainer)
	return err == nil && code == 0 && strings.TrimSpace(string(out)) == "true"
}

func (s *Server) ensureDiagnosticsViewer(runID string, inspectManifest bool) error {
	s.diagnosticsViewerMu.Lock()
	defer s.diagnosticsViewerMu.Unlock()

	reusable := s.diagnosticsViewerRun == runID && s.diagnosticsViewerContainer != "" && s.diagnosticsViewerAlive() && s.diagnosticsViewerHealthy()
	// Assets reuse the viewer; result navigation checks the latest diagnostic
	// report so retries refresh both the metric root and required map mounts.
	if reusable && !inspectManifest {
		return nil
	}

	cfg := s.currentConfig()
	runDir := filepath.Join(cfg.Paths.Runs, runID)
	if _, err := os.Stat(runDir); err != nil {
		return fmt.Errorf("diagnostics run unavailable: %w", err)
	}
	image := ""
	if s.Resources != nil && s.Resources.Diagnostics != nil {
		image = s.Resources.Diagnostics.Container.Image
	}
	if image == "" {
		return fmt.Errorf("diagnostics image is not available")
	}

	pullCtx, pullCancel := context.WithTimeout(s.serviceContext(), imagePullTimeout)
	_, pullErr := s.ensureImage(pullCtx, image)
	pullCancel()
	if pullErr != nil {
		return fmt.Errorf("prepare diagnostics viewer image: %w", pullErr)
	}
	name := "nib-diagnostics-result-" + strings.ReplaceAll(runID, "_", "-")
	port := strconv.Itoa(cfg.Diagnostics.Port)
	args := []string{
		"run", "--rm", "-d",
		"--name", name,
		"--pull", "never",
		"-p", fmt.Sprintf("%s:%s", net.JoinHostPort(cfg.Diagnostics.Host, port), port),
		"-v", volumeSpec(runDir, "/run", false),
	}
	manifestRaw, err := os.ReadFile(filepath.Join(runDir, "manifest.json"))
	if err != nil {
		return fmt.Errorf("read diagnostics result manifest: %w", err)
	}
	var manifest struct {
		Diagnostics []struct {
			Kind   string `json:"kind"`
			Status string `json:"status"`
			Entry  string `json:"entry"`
		} `json:"diagnostics"`
	}
	if err := json.Unmarshal(manifestRaw, &manifest); err != nil {
		return fmt.Errorf("read diagnostics result manifest: %w", err)
	}
	reportEntry := ""
	for _, attempt := range manifest.Diagnostics {
		if attempt.Kind == "report" && (attempt.Status == "succeeded" || attempt.Status == "partial") {
			reportEntry = attempt.Entry
		}
	}
	if reusable && reportEntry == s.diagnosticsViewerReport {
		return nil
	}
	args = append(args,
		"--entrypoint", "python",
		image,
		"-m", "diagnostics.diagnostics_server",
		"--run", "/run",
		"--port", port,
	)
	s.stopDiagnosticsViewerLocked()
	ctx, cancel := context.WithTimeout(s.serviceContext(), 60*time.Second)
	defer cancel()
	code, out, err := s.docker(ctx, args...)
	if err != nil {
		return fmt.Errorf("start diagnostics result viewer: %w", err)
	}
	if code != 0 {
		if old := s.previousViewer(ctx, cfg, image); old != nil {
			if old.Mounts[0].Source == runDir && s.diagnosticsViewerHealthy() {
				s.diagnosticsViewerRun, s.diagnosticsViewerContainer, s.diagnosticsViewerReport = runID, old.ID, reportEntry
				return nil
			}
			// The verified viewer serves another run or is unhealthy. Use its
			// immutable ID so a replacement with the same name cannot be stopped.
			if stopped, _, stopErr := s.docker(ctx, "rm", "-f", old.ID); stopErr == nil && stopped == 0 {
				code, out, err = s.docker(ctx, args...)
				if err != nil {
					return fmt.Errorf("restart diagnostics result viewer: %w", err)
				}
			}
		}
	}
	if code != 0 {
		return fmt.Errorf("start diagnostics result viewer: %s", strings.TrimSpace(string(out)))
	}
	s.diagnosticsViewerRun = runID
	s.diagnosticsViewerContainer = strings.TrimSpace(string(out))
	s.diagnosticsViewerReport = reportEntry
	if err := s.waitDiagnosticsViewer(ctx); err != nil {
		s.stopDiagnosticsViewerLocked()
		return err
	}
	return nil
}

func (s *Server) waitDiagnosticsViewer(ctx context.Context) error {
	address := net.JoinHostPort(s.currentConfig().Diagnostics.Host, strconv.Itoa(s.currentConfig().Diagnostics.Port))
	client := &http.Client{Timeout: 2 * time.Second}
	ticker := time.NewTicker(150 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return fmt.Errorf("diagnostics result viewer did not become ready: %w", ctx.Err())
		case <-ticker.C:
			response, err := client.Get("http://" + address + "/health")
			if err == nil {
				_ = response.Body.Close()
				if response.StatusCode == http.StatusOK {
					return nil
				}
			}
		}
	}
}

func (s *Server) diagnosticsViewerHealthy() bool {
	address := net.JoinHostPort(s.currentConfig().Diagnostics.Host, strconv.Itoa(s.currentConfig().Diagnostics.Port))
	client := &http.Client{Timeout: time.Second}
	response, err := client.Get("http://" + address + "/health")
	if err != nil {
		return false
	}
	defer response.Body.Close()
	return response.StatusCode == http.StatusOK
}

func (s *Server) stopDiagnosticsViewer() {
	s.diagnosticsViewerMu.Lock()
	defer s.diagnosticsViewerMu.Unlock()
	s.stopDiagnosticsViewerLocked()
}

func (s *Server) stopDiagnosticsViewerLocked() {
	name := s.diagnosticsViewerContainer
	s.diagnosticsViewerContainer = ""
	s.diagnosticsViewerRun = ""
	s.diagnosticsViewerReport = ""
	if name == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	_, _, _ = s.docker(ctx, "rm", "-f", name)
}

// A detached viewer can outlive the Handler. Only claim a running, disposable
// viewer with this installation's exact run mount, command and loopback port.
type viewerInfo struct {
	ID, Name, Path  string
	Args            []string
	State           struct{ Running bool }
	Config          struct{ Image string }
	HostConfig      struct{ AutoRemove bool }
	Mounts          []struct{ Type, Source, Destination string }
	NetworkSettings struct {
		Ports map[string][]struct{ HostIP, HostPort string }
	}
}

func (v viewerInfo) matches(cfg Config, image string) bool {
	port := strconv.Itoa(cfg.Diagnostics.Port)
	bindings := v.NetworkSettings.Ports[port+"/tcp"]
	if len(v.ID) != 64 || strings.Trim(v.ID, "0123456789abcdef") != "" ||
		!v.State.Running || !v.HostConfig.AutoRemove || v.Config.Image != image ||
		v.Path != "python" || !slices.Equal(v.Args, []string{"-m", "diagnostics.diagnostics_server", "--run", "/run", "--port", port}) ||
		len(v.Mounts) != 1 || len(bindings) != 1 || bindings[0].HostIP != cfg.Diagnostics.Host || bindings[0].HostPort != port {
		return false
	}
	m := v.Mounts[0]
	id := filepath.Base(m.Source)
	return m.Type == "bind" && m.Destination == "/run" && idPattern.MatchString(id) &&
		m.Source == filepath.Join(cfg.Paths.Runs, id) && v.Name == "/nib-diagnostics-result-"+strings.ReplaceAll(id, "_", "-")
}

func (s *Server) previousViewer(ctx context.Context, cfg Config, image string) *viewerInfo {
	code, out, err := s.docker(ctx, "ps", "--filter", "name=^/nib-diagnostics-result-", "--format", "{{.ID}}")
	if err != nil || code != 0 {
		return nil
	}
	for _, id := range strings.Fields(string(out)) {
		code, raw, err := s.docker(ctx, "container", "inspect", "--format", "{{json .}}", id)
		var v viewerInfo
		if err == nil && code == 0 && json.Unmarshal(raw, &v) == nil && v.matches(cfg, image) {
			return &v
		}
	}
	return nil
}
