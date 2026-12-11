package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

type settingsInventoryRunner struct {
	calls  [][]string
	output string
	code   int
}

func (r *settingsInventoryRunner) Run(_ context.Context, args ...string) (int, []byte, error) {
	r.calls = append(r.calls, args)
	if len(args) > 3 && args[3] == "inspect" {
		return 0, []byte("\"v2.1\"\nnull\n"), nil
	}
	return r.code, []byte(r.output), nil
}

func desktopSettingsRequest(s *Server, method, url, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "http://127.0.0.1"+url, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+s.Token)
	w := httptest.NewRecorder()
	s.Routes().ServeHTTP(w, req)
	return w
}

func TestDesktopSettingsInventory(t *testing.T) {
	s, _ := managementServer(t)
	s.Token = "settings-test"
	s.Config.Runtime.DockerContext = "selected-context"
	s.Resources.Diagnostics.Container.Image = "registry.example/diag@sha256:123"
	r := &settingsInventoryRunner{output: `{"Repository":"registry.example/nib/data","Tag":"test","Size":"41MB"}
{"Repository":"registry.example/diag","Tag":"<none>","Digest":"sha256:123","Size":"12MB"}
{"Repository":"private.example/model","Tag":"test","Size":"1GB"}
{"Repository":"registry.example/diag","Digest":"sha256:456","Size":"1GB"}`}
	s.Runner = r
	get := func(q string) *httptest.ResponseRecorder {
		return desktopSettingsRequest(s, "GET", "/v1/settings"+q, "")
	}
	if w := get(""); w.Code != 200 || !strings.Contains(w.Body.String(), `"network_mode":"none"`) || len(r.calls) != 0 {
		t.Fatal(w.Code, w.Body.String(), r.calls)
	}
	w := get("?inspect=images")
	var inventory struct {
		Images        []struct{ Repository, Tag, Digest, Size, Version string }
		SupportedSpec *string `json:"supported_spec"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &inventory) != nil || len(inventory.Images) != 2 || inventory.SupportedSpec != nil {
		t.Fatal(w.Code, w.Body.String())
	}
	if img := inventory.Images[0]; img.Repository != "registry.example/nib/data" || img.Tag != "test" || img.Size != "41MB" || img.Version != "v2.1" {
		t.Fatal(img)
	}
	if img := inventory.Images[1]; img.Tag != "" || img.Version != "" || img.Digest != "sha256:123" {
		t.Fatal(img)
	}
	want := [][]string{
		{"--context", "selected-context", "image", "ls", "--digests", "--format", "{{json .}}"},
		{"--context", "selected-context", "image", "inspect", "--format", `{{with .Config.Labels}}{{json (index . "org.opencontainers.image.version")}}{{else}}null{{end}}`, "--", "registry.example/nib/data:test", "registry.example/diag@sha256:123"},
	}
	if !reflect.DeepEqual(r.calls, want) {
		t.Fatal(r.calls)
	}
	r.output = ""
	if w := get("?inspect=images"); w.Code != 200 || !strings.Contains(w.Body.String(), `"images":[]`) {
		t.Fatal(w.Body.String())
	}
	r.code = 1
	if w := get("?inspect=images"); w.Code != 503 {
		t.Fatal(w.Code, w.Body.String())
	}
	r.code = 0
	r.output = "unparseable output"
	if w := get("?inspect=images"); w.Code != 503 {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestDesktopSettingsOutputFolders(t *testing.T) {
	t.Setenv("NIB_DATA_ROOT", "")
	s, _ := managementServer(t)
	s.Token = "settings-test"
	if err := os.WriteFile(s.Config.Source, []byte("{}\n"), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load(s.Config.Source)
	if err != nil {
		t.Fatal(err)
	}
	s.Config = cfg
	input := t.TempDir()
	s.Config.DataRoots = map[string]string{"data": input}
	pick := func(folder, path string) *httptest.ResponseRecorder {
		s.PickFolder = func() (string, error) { return path, nil }
		return desktopSettingsRequest(s, "POST", "/v1/settings/pick", fmt.Sprintf(`{"folder":%q}`, folder))
	}
	// An existing run remains in place after a redirect.
	if err := os.MkdirAll(cfg.Paths.Runs, 0700); err != nil {
		t.Fatal(err)
	}
	old := filepath.Join(cfg.Paths.Runs, "old-run")
	if err := os.WriteFile(old, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	runs, orders := t.TempDir(), t.TempDir()
	s.preparingResources = true
	if w := pick("runs", runs); w.Code != 409 {
		t.Fatal(w.Code, w.Body.String())
	}
	s.preparingResources = false
	s.jobs = map[string]*Job{"existing": {Status: "queued"}}
	if w := pick("orders", orders); w.Code != 409 {
		t.Fatal(w.Code, w.Body.String())
	}
	delete(s.jobs, "existing")
	alias := filepath.Join(t.TempDir(), "data-link")
	if err := os.Symlink(input, alias); err == nil {
		if w := pick("runs", alias); w.Code != 422 {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	for _, bad := range []string{input, cfg.Paths.Runs + string(filepath.Separator) + "missing", filepath.Dir(cfg.Source), filepath.Dir(input), old} {
		if w := pick("runs", bad); w.Code != 422 {
			t.Fatalf("accepted %q: %d %s", bad, w.Code, w.Body.String())
		}
	}
	used := t.TempDir()
	if err := os.WriteFile(filepath.Join(used, "user-file"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	if w := pick("orders", used); w.Code != 422 {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := pick("runs", runs); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := pick("orders", runs); w.Code != 422 {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := pick("orders", orders); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	raw, _ := json.Marshal(map[string]string{"data_id": "data", "data_root": orders})
	if w := desktopSettingsRequest(s, "PATCH", "/v1/settings", string(raw)); w.Code != 422 {
		t.Fatal(w.Code, w.Body.String())
	}
	w := desktopSettingsRequest(s, "GET", "/v1/settings", "")
	var view struct {
		Runs, Orders string
		NextRuns     string `json:"next_runs"`
		NextOrders   string `json:"next_orders"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &view) != nil || view.Runs != cfg.Paths.Runs || view.Orders != cfg.Paths.Orders || view.NextRuns != canonicalPath(runs) || view.NextOrders != canonicalPath(orders) {
		t.Fatal(w.Body.String())
	}
	loaded, err := Load(cfg.Source)
	if err != nil || loaded.Paths.Runs != canonicalPath(runs) || loaded.Paths.Orders != canonicalPath(orders) {
		t.Fatal(loaded.Paths, err)
	}
	if b, err := os.ReadFile(old); err != nil || string(b) != "keep" {
		t.Fatal(string(b), err)
	}
	if files, err := os.ReadDir(runs); err != nil || len(files) != 0 {
		t.Fatal(files, err)
	}
	history := t.TempDir()
	if err := os.WriteFile(filepath.Join(history, "completed-run"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	s.PickFolder = func() (string, error) { t.Fatal("desktop path invoked the Handler picker"); return "", nil }
	rawChosen, _ := json.Marshal(map[string]string{"folder": "runs", "chosen": history})
	if w := desktopSettingsRequest(s, "POST", "/v1/settings/pick", string(rawChosen)); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	w = desktopSettingsRequest(s, "GET", "/v1/settings", "")
	var picked struct {
		NextRuns string `json:"next_runs"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &picked) != nil || picked.NextRuns != canonicalPath(history) {
		t.Fatal(w.Body.String())
	}
	t.Setenv("NIB_DATA_ROOT", history)
	if _, err := Load(cfg.Source); err == nil {
		t.Fatal("accepted saved output overlapping environment data root")
	}
}
