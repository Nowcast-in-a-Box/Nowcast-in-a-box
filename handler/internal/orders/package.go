package orders

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"path"
	"slices"
	"strings"
	"time"

	"github.com/Nowcast-in-a-Box/Nowcast-in-a-box/handler/internal/resources"
)

const maxPackageBytes = 8 << 20

type RuntimeRequest struct {
	WidthKM             int               `json:"width_km,omitempty"`
	HeightKM            int               `json:"height_km,omitempty"`
	DataID              string            `json:"data_id,omitempty"`
	CenterLon           float64           `json:"center_lon,omitempty"`
	CenterLat           float64           `json:"center_lat,omitempty"`
	OrderID             string            `json:"order_id"`
	PackageID           string            `json:"package_id"`
	PackageSHA256       string            `json:"package_sha256"`
	OrderRevision       string            `json:"order_revision,omitempty"`
	EventID             string            `json:"event_id"`
	StartTime           string            `json:"context_start_time"`
	SampleStarts        []string          `json:"sample_starts,omitempty"`
	Models              []string          `json:"models"`
	ModelNames          map[string]string `json:"model_names,omitempty"`
	Metrics             []map[string]any  `json:"metrics,omitempty"`
	Visualization       bool              `json:"visualization"`
	VerificationModels  []string          `json:"verification_models,omitempty"`
	VisualizationModels []string          `json:"visualization_models,omitempty"`
}

type packageItem struct {
	ID             string                     `json:"order_item_id"`
	Product        string                     `json:"product_id"`
	Name           string                     `json:"product_name"`
	Version        string                     `json:"version_id"`
	Category       string                     `json:"category"`
	RuntimeModelID string                     `json:"runtime_model_id,omitempty"`
	Config         map[string]json.RawMessage `json:"resolved_configuration"`
	Bindings       []struct {
		Consumer      string `json:"consumer_order_item_id"`
		Producer      string `json:"producer_order_item_id"`
		Input         string `json:"input_name"`
		Output        string `json:"output_name"`
		Compatibility string `json:"compatibility"`
	} `json:"input_bindings"`
}

// MetricFamilies is the atlas verification catalog's method-to-family map.
// Runtime does not fetch atlas; tests fail if this copy drifts.
var MetricFamilies = map[string]string{
	"mae": "continuous", "rmse": "continuous", "me": "continuous",
	"ts": "yes_or_no", "bias": "yes_or_no", "ets": "yes_or_no", "far": "yes_or_no", "pod": "yes_or_no", "dts": "yes_or_no",
	"fss": "spatial", "corr": "moments",
}

func MetricGroups(config map[string]json.RawMessage, data *resources.DataResource) ([]map[string]any, error) {
	for key := range config {
		switch key {
		case "methods", "levels", "half_windows":
		default:
			return nil, fmt.Errorf("unknown metric field %q", key)
		}
	}
	methods, err := metricStrings(config["methods"])
	if err != nil || len(methods) == 0 || len(methods) > len(MetricFamilies) {
		return nil, fmt.Errorf("invalid metric configuration")
	}
	selected := map[string][]string{}
	seen := map[string]bool{}
	needsLevels := false
	needsWindows := false
	for _, method := range methods {
		family := MetricFamilies[method]
		if family == "" || seen[method] {
			return nil, fmt.Errorf("unsupported or repeated metric")
		}
		seen[method] = true
		selected[family] = append(selected[family], method)
		switch family {
		case "yes_or_no":
			needsLevels = true
		case "spatial":
			needsLevels = true
			needsWindows = true
		}
	}
	// Unused lists are not parsed. An empty or malformed threshold list must not
	// reject a metric that does not read thresholds.
	var levels []float64
	if needsLevels {
		levels, err = metricFloats(config["levels"])
		if err != nil || len(levels) == 0 || len(levels) > 16 {
			return nil, fmt.Errorf("invalid metric configuration")
		}
		levelSet := map[float64]bool{}
		levelMin, levelMax, unit := 0.0, 255.0, "raw"
		if data != nil {
			levelMin, levelMax = data.Verification.LevelMin, data.Verification.LevelMax
			if data.Verification.Unit != "" {
				unit = data.Verification.Unit
			}
		}
		for _, level := range levels {
			if level < levelMin || level > levelMax || levelSet[level] {
				return nil, fmt.Errorf("%s thresholds must be distinct values %g..%g %s", dataName(data), levelMin, levelMax, unit)
			}
			levelSet[level] = true
		}
	}
	var windows []int
	if needsWindows {
		windows, err = metricInts(config["half_windows"])
		if err != nil || len(windows) == 0 || len(windows) > 16 {
			return nil, fmt.Errorf("invalid metric configuration")
		}
		windowSet := map[int]bool{}
		for _, window := range windows {
			if window < 0 || window > 16 || windowSet[window] {
				return nil, fmt.Errorf("invalid or repeated spatial window")
			}
			windowSet[window] = true
		}
	}
	groups := []map[string]any{}
	for _, family := range []string{"continuous", "yes_or_no", "spatial", "moments"} {
		items := selected[family]
		if len(items) == 0 {
			continue
		}
		group := map[string]any{"family": family, "items": items}
		if family == "yes_or_no" || family == "spatial" {
			group["levels"] = levels
		}
		if family == "spatial" {
			group["half_windows"] = windows
		}
		groups = append(groups, group)
	}
	return groups, nil
}

func metricStrings(raw json.RawMessage) ([]string, error) {
	var values []string
	if err := json.Unmarshal(raw, &values); err != nil || values == nil {
		return nil, fmt.Errorf("invalid metric configuration")
	}
	return values, nil
}

func metricFloats(raw json.RawMessage) ([]float64, error) {
	var values []float64
	if err := json.Unmarshal(raw, &values); err != nil || values == nil {
		return nil, fmt.Errorf("invalid metric configuration")
	}
	return values, nil
}

func metricInts(raw json.RawMessage) ([]int, error) {
	var values []int
	if err := json.Unmarshal(raw, &values); err != nil || values == nil {
		return nil, fmt.Errorf("invalid metric configuration")
	}
	return values, nil
}

// ParseRuntimePackage checks the immutable package before selecting any execution.
// Templates and deployment material remain inert bytes.
func ParseRuntimePackage(raw []byte, expected string, registry *resources.Resources) (RuntimeRequest, error) {
	if registry == nil {
		return RuntimeRequest{}, fmt.Errorf("runtime resources are not loaded")
	}
	var request RuntimeRequest
	digest := sha256.Sum256(raw)
	if len(raw) > maxPackageBytes || hex.EncodeToString(digest[:]) != expected {
		return request, fmt.Errorf("package size or SHA256 mismatch")
	}
	archive, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return request, err
	}
	if len(archive.File) > 128 {
		return request, fmt.Errorf("too many package entries")
	}
	files := map[string][]byte{}
	var expanded uint64
	for _, entry := range archive.File {
		name := entry.Name
		if name == "" || strings.Contains(name, "\\") || strings.HasPrefix(name, "/") || path.Clean(name) != name || strings.Contains(name, ":") || name == ".." || strings.HasPrefix(name, "../") || entry.Mode()&os.ModeSymlink != 0 {
			return request, fmt.Errorf("unsafe archive entry")
		}
		if _, found := files[name]; found {
			return request, fmt.Errorf("duplicate archive entry")
		}
		if entry.UncompressedSize64 > maxPackageBytes-expanded {
			return request, fmt.Errorf("expanded package too large")
		}
		expanded += entry.UncompressedSize64
		stream, err := entry.Open()
		if err != nil {
			return request, err
		}
		body, readErr := io.ReadAll(io.LimitReader(stream, maxPackageBytes+1))
		closeErr := stream.Close()
		if readErr != nil {
			return request, readErr
		}
		if closeErr != nil {
			return request, closeErr
		}
		if len(body) > maxPackageBytes {
			return request, fmt.Errorf("archive entry too large")
		}
		files[name] = body
	}
	var manifest struct {
		Schema    string        `json:"schema_version"`
		OrderID   string        `json:"order_id"`
		PackageID string        `json:"package_id"`
		Items     []packageItem `json:"items"`
		Entries   []struct {
			Path string `json:"path"`
			SHA  string `json:"sha256"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(files["manifest.json"], &manifest); err != nil {
		return request, err
	}
	if manifest.Schema != "nib-package-v0" || manifest.OrderID == "" || manifest.PackageID == "" {
		return request, fmt.Errorf("unsupported package manifest")
	}
	if len(manifest.Items) > 6 {
		return request, fmt.Errorf("too many runtime selections")
	}
	listed := map[string]bool{}
	for _, entry := range manifest.Entries {
		body, found := files[entry.Path]
		if !found || listed[entry.Path] || entry.Path == "manifest.json" || entry.Path == "checksums.sha256" {
			return request, fmt.Errorf("invalid manifest entry")
		}
		hash := sha256.Sum256(body)
		if hex.EncodeToString(hash[:]) != entry.SHA {
			return request, fmt.Errorf("manifest entry checksum/size mismatch")
		}
		listed[entry.Path] = true
	}
	for name := range files {
		if name != "manifest.json" && name != "checksums.sha256" && !listed[name] {
			return request, fmt.Errorf("unregistered archive entry")
		}
	}
	lines := strings.Split(strings.TrimSpace(string(files["checksums.sha256"])), "\n")
	checks := map[string]bool{}
	for _, line := range lines {
		parts := strings.SplitN(line, "  ", 2)
		if len(parts) != 2 || checks[parts[1]] {
			return request, fmt.Errorf("invalid checksum list")
		}
		body, found := files[parts[1]]
		if !found || parts[1] == "checksums.sha256" {
			return request, fmt.Errorf("invalid checksum target")
		}
		sum := sha256.Sum256(body)
		if hex.EncodeToString(sum[:]) != parts[0] {
			return request, fmt.Errorf("package entry checksum mismatch")
		}
		checks[parts[1]] = true
	}
	if len(checks) != len(files)-1 {
		return request, fmt.Errorf("incomplete checksum list")
	}
	var order struct {
		OrderID string        `json:"order_id"`
		Items   []packageItem `json:"items"`
	}
	if json.Unmarshal(files["order.json"], &order) != nil || order.OrderID != manifest.OrderID {
		return request, fmt.Errorf("order identity mismatch")
	}
	left, _ := json.Marshal(order.Items)
	right, _ := json.Marshal(manifest.Items)
	if !bytes.Equal(left, right) {
		return request, fmt.Errorf("order and manifest selections disagree")
	}
	request.OrderID = manifest.OrderID
	request.PackageID = manifest.PackageID
	request.PackageSHA256 = expected
	itemCategories := map[string]string{}
	dataItem := ""
	var dataResource *resources.DataResource
	for _, item := range manifest.Items {
		if item.ID == "" || itemCategories[item.ID] != "" {
			return request, fmt.Errorf("repeated item")
		}
		itemCategories[item.ID] = item.Category
		switch item.Category {
		case "data", "model", "evaluation", "visualization":
		default:
			return request, fmt.Errorf("unsupported product category %q", item.Category)
		}
	}
	for _, item := range manifest.Items {
		if item.Category != "data" {
			continue
		}
		if dataItem != "" {
			return request, fmt.Errorf("one data product required")
		}
		resource, ok := registry.DataByProductID(item.Product)
		if !ok {
			return request, fmt.Errorf("this Handler does not package data product %q; update its resources", item.Product)
		}
		dataItem, dataResource = item.ID, resource
		request.DataID = resource.ID
		if json.Unmarshal(item.Config["event_id"], &request.EventID) != nil || json.Unmarshal(item.Config["context_start_time"], &request.StartTime) != nil {
			return request, fmt.Errorf("invalid data window configuration")
		}
		if raw, ok := item.Config["sample_starts"]; ok {
			var starts []string
			if json.Unmarshal(raw, &starts) != nil || len(starts) == 0 || len(starts) > 32 {
				return request, fmt.Errorf("invalid sample_starts; expected 1..32 UTC start times")
			}
			seen := map[string]bool{}
			for _, start := range starts {
				stamp, err := time.Parse(time.RFC3339, start)
				_, zoneOffset := stamp.Zone()
				if err != nil || zoneOffset != 0 || seen[start] {
					return request, fmt.Errorf("sample_starts must be distinct explicit UTC times")
				}
				seen[start] = true
			}
			if starts[0] != request.StartTime {
				return request, fmt.Errorf("sample_starts must start with context_start_time")
			}
			request.SampleStarts = starts
		}
		if raw, ok := item.Config["center_lon"]; ok {
			if json.Unmarshal(raw, &request.CenterLon) != nil || math.IsNaN(request.CenterLon) || math.IsInf(request.CenterLon, 0) {
				return request, fmt.Errorf("invalid region center")
			}
		}
		if raw, ok := item.Config["center_lat"]; ok {
			if json.Unmarshal(raw, &request.CenterLat) != nil || math.IsNaN(request.CenterLat) || math.IsInf(request.CenterLat, 0) {
				return request, fmt.Errorf("invalid region center")
			}
		}
	}
	if dataItem == "" {
		return request, fmt.Errorf("one data product required")
	}
	if len(request.SampleStarts) == 0 {
		request.SampleStarts = []string{request.StartTime}
	}
	modelItems := map[string]bool{}
	modelIDs := map[string]string{}
	for _, item := range manifest.Items {
		if item.Category != "model" {
			continue
		}
		if len(item.Config) != 0 {
			return request, fmt.Errorf("invalid model configuration")
		}
		var model *resources.ModelResource
		var ok bool
		if item.RuntimeModelID != "" {
			model, ok = registry.ModelByID(request.DataID, item.RuntimeModelID)
		} else {
			model, ok = registry.ModelByProductID(request.DataID, item.Product)
		}
		if !ok {
			return request, fmt.Errorf("this Handler does not package model %q for data %q", item.Product, request.DataID)
		}
		if slices.Contains(request.Models, model.ID) {
			return request, fmt.Errorf("duplicate model")
		}
		request.Models = append(request.Models, model.ID)
		if item.Name != "" {
			if request.ModelNames == nil {
				request.ModelNames = map[string]string{}
			}
			request.ModelNames[model.ID] = item.Name
		}
		modelItems[item.ID] = true
		modelIDs[item.ID] = model.ID
	}
	for _, item := range manifest.Items {
		switch item.Category {
		case "evaluation":
			if request.Metrics != nil {
				return request, fmt.Errorf("invalid evaluation product")
			}
			groups, err := MetricGroups(item.Config, dataResource)
			if err != nil {
				return request, err
			}
			request.Metrics = groups
		case "visualization":
			if len(item.Config) != 0 {
				return request, fmt.Errorf("invalid visualization configuration")
			}
			request.Visualization = true
		}
	}
	if dataItem == "" || len(request.Models) == 0 || !idPattern.MatchString(request.EventID) {
		return request, fmt.Errorf("data/sample/model selection is incomplete")
	}
	for _, item := range manifest.Items {
		if item.Category == "data" && len(item.Bindings) != 0 {
			return request, fmt.Errorf("data product has unexpected bindings")
		}
		for _, binding := range item.Bindings {
			if binding.Consumer != item.ID || binding.Compatibility != "compatible" || itemCategories[binding.Producer] == "" {
				return request, fmt.Errorf("unresolved or incompatible binding")
			}
		}
		if modelItems[item.ID] {
			if len(item.Bindings) != 1 || item.Bindings[0].Producer != dataItem || item.Bindings[0].Input != "observations" || item.Bindings[0].Output != "observations" {
				return request, fmt.Errorf("model is not bound to selected observations")
			}
		}
		if item.Category == "evaluation" || item.Category == "visualization" {
			forecastModels := []string{}
			seen := map[string]bool{}
			observation := false
			for _, binding := range item.Bindings {
				model := modelIDs[binding.Producer]
				if binding.Input == "forecast" && binding.Output == "forecast" && model != "" && !seen[model] {
					seen[model] = true
					forecastModels = append(forecastModels, model)
				} else if item.Category == "visualization" && !observation && binding.Input == "reference_observation" && binding.Output == "observations" && binding.Producer == dataItem {
					observation = true
				} else if item.Category == "evaluation" && !observation && binding.Input == "observations" && binding.Output == "observations" && binding.Producer == dataItem {
					observation = true
				} else {
					return request, fmt.Errorf("invalid or repeated diagnostic binding")
				}
			}
			if len(forecastModels) == 0 || (item.Category == "evaluation" && !observation) {
				return request, fmt.Errorf("diagnostic is not bound to selected fields")
			}
			if item.Category == "evaluation" {
				request.VerificationModels = forecastModels
			} else {
				for _, model := range forecastModels {
					if !slices.Contains(request.VisualizationModels, model) {
						request.VisualizationModels = append(request.VisualizationModels, model)
					}
				}
			}
		}
	}
	return request, nil
}

func dataName(data *resources.DataResource) string {
	if data == nil {
		return "data"
	}
	return data.Name
}
