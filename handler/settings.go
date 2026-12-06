package handler

import (
	"github.com/Nowcast-in-a-Box/Nowcast-in-a-box/handler/internal/platform"

	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// localSettings is the small state the Hub saves on this computer. It lives
// next to config.yaml so the download folder stays self-contained and never
// needs a privileged per-user directory. The file is gitignored.
type localSettings struct {
	// DataRoot is the pre-multi-dataset shape. It becomes a fallback for any
	// data source without an explicit entry; the next save writes DataRoots.
	DataRoot      string            `json:"data_root,omitempty"`
	DataRoots     map[string]string `json:"data_roots,omitempty"`
	Runs          string            `json:"runs,omitempty"`
	Orders        string            `json:"orders,omitempty"`
	ImageOverride *string           `json:"image_override,omitempty"`
	ImageSource   string            `json:"image_source,omitempty"`
	ImageRegistry *string           `json:"image_registry,omitempty"`
	ImageMirror   *string           `json:"image_mirror,omitempty"`
	WeightSource  *string           `json:"weight_source,omitempty"`
}

// localStateDir is where this install keeps the small files next to config.yaml.
func localStateDir(cfg Config) (string, error) {
	if cfg.Source != "" {
		return filepath.Dir(cfg.Source), nil
	}
	executable, err := os.Executable()
	if err != nil {
		return "", fmt.Errorf("locate the Handler program directory: %w", err)
	}
	return filepath.Dir(executable), nil
}

func statePath(cfg Config, name string) (string, error) {
	dir, err := localStateDir(cfg)
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, name), nil
}

func settingsPath(cfg Config) (string, error) {
	return statePath(cfg, settingsFileName)
}

func readSettings(cfg Config) (localSettings, error) {
	var settings localSettings
	path, err := settingsPath(cfg)
	if err != nil {
		return settings, err
	}
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return settings, nil
	}
	if err != nil {
		return settings, fmt.Errorf("read %s: %w", settingsFileName, err)
	}
	if err := json.Unmarshal(raw, &settings); err != nil {
		return settings, fmt.Errorf("%s is not valid JSON: %w; remove it or restore a data_roots entry", settingsFileName, err)
	}
	return settings, nil
}

func writeSettings(cfg Config, settings localSettings) error {
	path, err := settingsPath(cfg)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".nib-settings-*")
	if err != nil {
		return err
	}
	name := file.Name()
	defer os.Remove(name)
	if err := file.Chmod(0o600); err != nil {
		file.Close()
		return err
	}
	if _, err := file.Write(append(raw, '\n')); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(name, path)
}

// applySettings merges saved local settings over config.yaml. Relative roots
// are resolved against the settings file.
func (c *Config) applySettings() error {
	settings, err := readSettings(*c)
	if err != nil {
		return err
	}
	path, err := settingsPath(*c)
	if err != nil {
		return err
	}
	resolve := func(value string) string {
		if value == "" || filepath.IsAbs(value) {
			return filepath.Clean(value)
		}
		return filepath.Join(filepath.Dir(path), value)
	}
	if len(settings.DataRoots) > 0 {
		c.DataRoots = map[string]string{}
		for id, value := range settings.DataRoots {
			c.DataRoots[id] = resolve(value)
		}
	}
	if settings.DataRoot != "" {
		c.DataRootFallback = resolve(settings.DataRoot)
	}
	source, err := normalizeImageSource(c.Runtime.ImageSource)
	if err != nil {
		return err
	}
	if settings.ImageSource != "" {
		source, err = normalizeImageSource(settings.ImageSource)
		if err != nil {
			return fmt.Errorf("nib-settings.json image_source: %w", err)
		}
	}
	c.Runtime.ImageSource = source
	for _, setting := range []struct {
		saved  *string
		target *string
	}{
		{settings.ImageOverride, &c.Runtime.ImageOverride},
		{settings.ImageRegistry, &c.Runtime.ImageRegistry},
		{settings.ImageMirror, &c.Runtime.ImageMirror},
	} {
		if setting.saved != nil {
			*setting.target = *setting.saved
		}
		value, err := normalizeImagePrefix(*setting.target)
		if err != nil {
			return err
		}
		*setting.target = value
	}
	if settings.WeightSource != nil {
		if strings.TrimSpace(*settings.WeightSource) == "" {
			c.Paths.WeightSource = ""
		} else {
			c.Paths.WeightSource = resolve(strings.TrimSpace(*settings.WeightSource))
		}
	}
	for _, folder := range []struct {
		saved, other string
		target       *string
	}{
		{settings.Runs, c.Paths.Orders, &c.Paths.Runs}, {settings.Orders, c.Paths.Runs, &c.Paths.Orders},
	} {
		if folder.saved == "" {
			continue
		}
		if err := validateOutputFolder(*c, folder.saved, folder.other); err != nil {
			return err
		}
		*folder.target = folder.saved
	}
	if settings.Runs != "" && settings.Orders != "" && foldersOverlap(settings.Runs, settings.Orders) {
		return fmt.Errorf("saved run and pipeline folders overlap")
	}
	return nil
}

func (s *Server) dataRoot(id string) string {
	if root := s.currentConfig().DataRoots[id]; root != "" {
		return root
	}
	return s.currentConfig().DataRootFallback
}

type settingsDataset struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

func (s *Server) settingsDatasets() []settingsDataset {
	root := s.Config.Paths.Resources
	resources := s.resources()
	if resources != nil && resources.Root != "" {
		root = resources.Root
	}
	var catalog struct {
		Readers []settingsDataset `json:"data_adapters"`
	}
	raw, err := os.ReadFile(filepath.Join(root, "atlas", "runtime", "adapters-catalog.json"))
	if err == nil && json.Unmarshal(raw, &catalog) == nil && catalog.Readers != nil {
		return catalog.Readers
	}
	datasets := []settingsDataset{}
	if resources != nil {
		for _, data := range resources.DataSources() {
			datasets = append(datasets, settingsDataset{ID: data.ID, Title: data.Name})
		}
	}
	return datasets
}

func (s *Server) knownReader(id string) bool {
	for _, dataset := range s.settingsDatasets() {
		if id != "" && dataset.ID == id {
			return true
		}
	}
	return false
}

func settingsResponse(config Config, datasets []settingsDataset, saved localSettings) map[string]any {
	roots := make(map[string]string, len(config.DataRoots))
	for id, root := range config.DataRoots {
		roots[id] = root
	}
	if config.DataRootFallback != "" {
		for _, dataset := range datasets {
			if _, ok := roots[dataset.ID]; !ok {
				roots[dataset.ID] = config.DataRootFallback
			}
		}
		if len(roots) == 0 {
			roots[""] = config.DataRootFallback
		}
	}
	runs, orders := config.Paths.Runs, config.Paths.Orders
	if saved.Runs != "" {
		runs = saved.Runs
	}
	if saved.Orders != "" {
		orders = saved.Orders
	}
	return map[string]any{"runs": config.Paths.Runs, "orders": config.Paths.Orders, "next_runs": runs, "next_orders": orders, "network_mode": "none", "datasets": datasets, "data_roots": roots, "image_override": config.Runtime.ImageOverride, "image_source": config.Runtime.ImageSource, "image_registry": config.Runtime.ImageRegistry, "image_mirror": config.Runtime.ImageMirror, "weight_source": config.Paths.WeightSource, "image_sources": []string{"official", "mirror", "auto"}}
}

func (s *Server) handleInstalledImages(w http.ResponseWriter, r *http.Request) {
	if err := s.resourceFailure(); err != nil {
		runtimeError(w, 503, err)
		return
	}
	resources, cfg := s.resources(), s.currentConfig()
	catalog := map[string]bool{}
	add := func(ref string) {
		catalog[ref] = true
		for _, prefix := range []string{cfg.Runtime.ImageRegistry, cfg.Runtime.ImageMirror, cfg.Runtime.ImageOverride} {
			if prefix != "" {
				catalog[qualifyImage(ref, prefix)] = true
			}
		}
	}
	for _, data := range resources.Data {
		add(data.Container.Image)
	}
	for _, models := range resources.Models {
		for _, model := range models {
			add(model.Container.Image)
		}
	}
	if resources.Diagnostics != nil {
		add(resources.Diagnostics.Container.Image)
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	code, out, err := s.docker(ctx, "image", "ls", "--digests", "--format", "{{json .}}")
	if err != nil || code != 0 {
		runtimeError(w, 503, fmt.Errorf("installed images unavailable; check the configured Docker context"))
		return
	}
	type installedImage struct {
		Repository string `json:"repository"`
		Tag        string `json:"tag,omitempty"`
		Digest     string `json:"digest,omitempty"`
		Version    string `json:"version,omitempty"`
		Size       string `json:"size,omitempty"`
	}
	images := []installedImage{}
	inspect := []string{"image", "inspect", "--format", `{{with .Config.Labels}}{{json (index . "org.opencontainers.image.version")}}{{else}}null{{end}}`, "--"}
	decoder := json.NewDecoder(bytes.NewReader(out))
	for {
		var image installedImage
		if err := decoder.Decode(&image); err == io.EOF {
			break
		} else if err != nil || image.Repository == "" {
			runtimeError(w, 503, fmt.Errorf("Docker returned an unreadable image inventory"))
			return
		}
		if !catalog[image.Repository+":"+image.Tag] && !catalog[image.Repository+"@"+image.Digest] {
			continue
		}
		if image.Tag == "<none>" {
			image.Tag = ""
		}
		if image.Digest == "<none>" {
			image.Digest = ""
		}
		ref := image.Repository + ":" + image.Tag
		if image.Digest != "" {
			ref = image.Repository + "@" + image.Digest
		}
		inspect = append(inspect, ref)
		images = append(images, image)
	}
	if len(images) > 0 {
		// An image can disappear between listing and inspection. Keep its listed metadata.
		if code, labels, err := s.docker(ctx, inspect...); code == 0 && err == nil {
			versions := json.NewDecoder(bytes.NewReader(labels))
			for i := range images {
				if err := versions.Decode(&images[i].Version); err != nil {
					break
				}
			}
		}
	}
	writeJSON(w, 200, map[string]any{"images": images, "supported_spec": nil})
}

func (s *Server) handleSettings(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		if r.URL.Query().Get("inspect") == "images" {
			s.handleInstalledImages(w, r)
			return
		}
		cfg := s.currentConfig()
		saved, err := readSettings(cfg)
		if err != nil {
			runtimeError(w, 500, err)
			return
		}
		writeJSON(w, 200, settingsResponse(cfg, s.settingsDatasets(), saved))
		return
	}
	var update settingsUpdate
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&update); err != nil {
		runtimeError(w, 400, err)
		return
	}
	if decoder.Decode(&struct{}{}) != io.EOF {
		runtimeError(w, 400, fmt.Errorf("one request object required"))
		return
	}
	s.saveSettings(w, update)
}

func (s *Server) handlePickDataRoot(w http.ResponseWriter, r *http.Request) {
	var update struct {
		DataID string `json:"data_id"`
		Folder string `json:"folder"`
		Chosen string `json:"chosen"`
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4096))
	if err != nil {
		runtimeError(w, 400, err)
		return
	}
	if text := strings.TrimSpace(string(raw)); text != "" {
		decoder := json.NewDecoder(strings.NewReader(text))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&update); err != nil {
			runtimeError(w, 400, err)
			return
		}
		if decoder.Decode(&struct{}{}) != io.EOF {
			runtimeError(w, 400, fmt.Errorf("one request object required"))
			return
		}
	}
	if update.DataID == "" {
		update.DataID = r.URL.Query().Get("data_id")
	}
	if (update.DataID == "") == (update.Folder == "") || (update.Folder != "" && update.Folder != "runs" && update.Folder != "orders") {
		runtimeError(w, 400, fmt.Errorf("select a data_id or a folder (runs or orders)"))
		return
	}
	chosen := update.Chosen
	if chosen == "" {
		pick := s.PickFolder
		if pick == nil {
			pick = platform.NativePickFolder
		}
		var err error
		chosen, err = pick()
		if err != nil {
			runtimeError(w, 409, err)
			return
		}
	}
	if update.Folder != "" {
		s.saveSettings(w, settingsUpdate{folder: update.Folder, chosen: chosen})
		return
	}
	s.saveDataRoot(w, update.DataID, chosen)
}

type settingsUpdate struct {
	folder, chosen string  // Output paths are validated after native or desktop selection.
	DataID         string  `json:"data_id"`
	DataRoot       *string `json:"data_root"`
	ImageOverride  *string `json:"image_override"`
	ImageSource    *string `json:"image_source"`
	ImageRegistry  *string `json:"image_registry"`
	ImageMirror    *string `json:"image_mirror"`
	WeightSource   *string `json:"weight_source"`
}

func (s *Server) saveImageSource(w http.ResponseWriter, requested string) {
	s.saveSettings(w, settingsUpdate{ImageSource: &requested})
}

func (s *Server) saveDataRoot(w http.ResponseWriter, dataID, requested string) {
	s.saveSettings(w, settingsUpdate{DataID: dataID, DataRoot: &requested})
}

// Lock order is recovery, registry (briefly), images, jobs, resources, config.
// Never wait for an active operation while holding a settings lock.
func (s *Server) lockSettings() (func(), error) {
	busy := fmt.Errorf("wait for active tasks or resource preparation before changing settings")
	if !s.recoveryMu.TryLock() {
		return nil, busy
	}
	if !s.executionMu.TryLock() {
		s.recoveryMu.Unlock()
		return nil, busy
	}
	active := len(s.executions) > 0
	s.executionMu.Unlock()
	if active || !s.imageMu.TryLock() {
		s.recoveryMu.Unlock()
		return nil, busy
	}
	s.jobsMu.Lock()
	s.resourcesMu.Lock()
	unlock := func() { s.resourcesMu.Unlock(); s.jobsMu.Unlock(); s.imageMu.Unlock(); s.recoveryMu.Unlock() }
	if s.stopping || s.preparingResources {
		unlock()
		return nil, busy
	}
	for _, job := range s.jobs {
		if job.Status == "running" || job.Status == "queued" {
			unlock()
			return nil, busy
		}
	}
	return unlock, nil
}

// Output folders can later contain files removed by normal run/order operations.
func foldersOverlap(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	a, b = canonicalPath(a), canonicalPath(b)
	contains := func(root, path string) bool {
		rootInfo, _ := os.Stat(root)
		for {
			if path == root {
				return true
			}
			if info, err := os.Stat(path); err == nil && rootInfo != nil && os.SameFile(rootInfo, info) {
				return true
			}
			parent := filepath.Dir(path)
			if parent == path {
				return false
			}
			path = parent
		}
	}
	return contains(a, b) || contains(b, a)
}

func validateOutputFolder(cfg Config, path string, protected ...string) error {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil || !validReaderRoot(path) || resolved != path {
		return fmt.Errorf("output folder must be an existing absolute directory without symlink redirection: %s", path)
	}
	if info, err := os.Stat(path); err != nil || !info.IsDir() {
		return fmt.Errorf("invalid output folder: %s", path)
	}
	state, err := localStateDir(cfg)
	if err != nil {
		return err
	}
	session, err := sessionDirectory(cfg)
	if err != nil {
		return err
	}
	protected = append(protected, state, session, cfg.Paths.Resources, cfg.Paths.Artifacts, cfg.Paths.WeightSource, cfg.DataRootFallback, cfg.Paths.DataRoot, os.Getenv("NIB_DATA_ROOT"))
	for _, root := range cfg.DataRoots {
		protected = append(protected, root)
	}
	for _, root := range protected {
		if foldersOverlap(root, path) {
			return fmt.Errorf("output folder overlaps a protected folder: %s", root)
		}
	}
	return nil
}

func checkWritableFolder(path string, requireEmpty bool) error {
	dir, err := os.Open(path)
	if err != nil {
		return err
	}
	defer dir.Close()
	if requireEmpty {
		if _, err := dir.Readdirnames(1); err != io.EOF {
			if err != nil {
				return err
			}
			return fmt.Errorf("choose an empty directory dedicated to saved pipelines")
		}
	}
	probe, err := os.CreateTemp(path, ".nib-write-check-*")
	if err != nil {
		return fmt.Errorf("output folder is not writable: %w", err)
	}
	closeErr := probe.Close()
	if err := os.Remove(probe.Name()); err != nil {
		return err
	}
	return closeErr
}

func (s *Server) saveSettings(w http.ResponseWriter, update settingsUpdate) {
	hasRoot := update.DataID != "" || update.DataRoot != nil
	if update.folder == "" && !hasRoot && update.ImageSource == nil && update.ImageRegistry == nil && update.ImageMirror == nil && update.ImageOverride == nil && update.WeightSource == nil {
		runtimeError(w, 400, fmt.Errorf("data_id and data_root, or runtime settings, are required"))
		return
	}
	if update.ImageSource != nil {
		value, err := normalizeImageSource(*update.ImageSource)
		if err != nil {
			runtimeError(w, 422, err)
			return
		}
		update.ImageSource = &value
	}
	if update.ImageOverride != nil && os.Getenv("NIB_IMAGE_OVERRIDE") != "" {
		runtimeError(w, 409, fmt.Errorf("NIB_IMAGE_OVERRIDE overrides this setting"))
		return
	}
	for _, target := range []**string{&update.ImageRegistry, &update.ImageMirror, &update.ImageOverride} {
		if *target == nil {
			continue
		}
		value, err := normalizeImagePrefix(**target)
		if err != nil {
			runtimeError(w, 422, err)
			return
		}
		*target = &value
	}
	if update.WeightSource != nil {
		value := strings.TrimSpace(*update.WeightSource)
		update.WeightSource = &value
	}
	if hasRoot {
		if update.DataID == "" || update.DataRoot == nil {
			runtimeError(w, 400, fmt.Errorf("data_id and data_root are required"))
			return
		}
		if os.Getenv("NIB_DATA_ROOT") != "" {
			runtimeError(w, 409, fmt.Errorf("NIB_DATA_ROOT overrides this setting; unset it before changing config"))
			return
		}
		if !s.knownReader(update.DataID) {
			runtimeError(w, 422, fmt.Errorf("unknown data reader %q", update.DataID))
			return
		}
		if root := *update.DataRoot; root != "" {
			if !filepath.IsAbs(root) || strings.ContainsAny(root, ",\"\x00\r\n") || strings.Contains(strings.TrimPrefix(root, filepath.VolumeName(root)), ":") {
				runtimeError(w, 422, fmt.Errorf("data root must be an absolute local mount path"))
				return
			}
			root = filepath.Clean(root)
			if info, err := os.Stat(root); err != nil || !info.IsDir() {
				runtimeError(w, 422, fmt.Errorf("data root must be an existing local directory"))
				return
			}
			update.DataRoot = &root
		}
	}
	datasets := s.settingsDatasets()
	unlock, err := s.lockSettings()
	if err != nil {
		runtimeError(w, 409, err)
		return
	}
	defer unlock()
	s.configMu.Lock()
	defer s.configMu.Unlock()
	settings, err := readSettings(s.Config)
	if err != nil {
		runtimeError(w, 500, err)
		return
	}
	cfg := s.Config
	cfg.DataRoots = make(map[string]string, len(s.Config.DataRoots)+1)
	for id, root := range s.Config.DataRoots {
		cfg.DataRoots[id] = root
	}
	cfg.Runtime.AllowedOrigins = append([]string(nil), cfg.Runtime.AllowedOrigins...)
	if hasRoot {
		if settings.DataRoots == nil {
			settings.DataRoots = map[string]string{}
		}
		if *update.DataRoot == "" {
			delete(cfg.DataRoots, update.DataID)
			delete(settings.DataRoots, update.DataID)
		} else {
			cfg.DataRoots[update.DataID] = *update.DataRoot
			settings.DataRoots[update.DataID] = *update.DataRoot
		}
	}
	if update.ImageSource != nil {
		settings.ImageSource = *update.ImageSource
		cfg.Runtime.ImageSource = *update.ImageSource
	}
	if update.ImageRegistry != nil {
		settings.ImageRegistry = update.ImageRegistry
		cfg.Runtime.ImageRegistry = *update.ImageRegistry
	}
	if update.ImageMirror != nil {
		settings.ImageMirror = update.ImageMirror
		cfg.Runtime.ImageMirror = *update.ImageMirror
	}
	if update.ImageOverride != nil {
		settings.ImageOverride = update.ImageOverride
		cfg.Runtime.ImageOverride = *update.ImageOverride
	}
	if update.WeightSource != nil {
		settings.WeightSource = update.WeightSource
		cfg.Paths.WeightSource = ""
		if *update.WeightSource != "" {
			path, err := settingsPath(cfg)
			if err != nil {
				runtimeError(w, 500, err)
				return
			}
			value := *update.WeightSource
			if !filepath.IsAbs(value) {
				value = filepath.Join(filepath.Dir(path), value)
			}
			cfg.Paths.WeightSource = filepath.Clean(value)
		}
	}
	if update.folder != "" {
		active, other, pendingOther, target := cfg.Paths.Runs, cfg.Paths.Orders, settings.Orders, &settings.Runs
		if update.folder == "orders" {
			active, other, pendingOther, target = cfg.Paths.Orders, cfg.Paths.Runs, settings.Runs, &settings.Orders
		}
		chosen, err := filepath.EvalSymlinks(update.chosen)
		if err != nil || !validReaderRoot(chosen) {
			runtimeError(w, 422, fmt.Errorf("choose an existing absolute folder"))
			return
		}
		if chosen != canonicalPath(active) && chosen != *target {
			if err := validateOutputFolder(cfg, chosen, other, pendingOther, active); err != nil {
				runtimeError(w, 422, err)
				return
			}
			if err := checkWritableFolder(chosen, update.folder == "orders"); err != nil {
				runtimeError(w, 422, err)
				return
			}
		}
		if chosen != canonicalPath(active) || *target != "" {
			// The original config folder may be inside the installation.
			if chosen == canonicalPath(active) && validateOutputFolder(cfg, chosen, other, pendingOther) != nil {
				*target = ""
			} else {
				*target = chosen
			}
		}
	}
	for _, root := range []string{cfg.Paths.Runs, cfg.Paths.Orders, settings.Runs, settings.Orders} {
		if (hasRoot && foldersOverlap(*update.DataRoot, root)) || (update.WeightSource != nil && foldersOverlap(cfg.Paths.WeightSource, root)) {
			runtimeError(w, 422, fmt.Errorf("input and output folders must be separate"))
			return
		}
	}
	if err := writeSettings(cfg, settings); err != nil {
		runtimeError(w, 500, fmt.Errorf("save %s next to config.yaml: %w", settingsFileName, err))
		return
	}
	// Keep immutable fields untouched while requests read them without configMu.
	s.Config.DataRoots = cfg.DataRoots
	s.Config.Runtime.ImageSource = cfg.Runtime.ImageSource
	s.Config.Runtime.ImageRegistry = cfg.Runtime.ImageRegistry
	s.Config.Runtime.ImageMirror = cfg.Runtime.ImageMirror
	s.Config.Runtime.ImageOverride = cfg.Runtime.ImageOverride
	s.Config.Paths.WeightSource = cfg.Paths.WeightSource
	s.resourcesLoaded = false
	writeJSON(w, 200, settingsResponse(cfg, datasets, settings))
}
