package handler

import (
	"github.com/Nowcast-in-a-Box/Nowcast-in-a-box/handler/internal/orders"
	"gopkg.in/yaml.v3"
	"os"
	"path/filepath"
)

// Atlas versions describe product contracts, not the version installed in Docker.
type catalogProduct struct {
	ID          string `yaml:"product_id" json:"id"`
	Provider    string `yaml:"provider" json:"provider"`
	Description string `yaml:"description" json:"description"`
	Maturity    string `yaml:"maturity" json:"maturity"`
	Versions    []struct {
		ID       string `yaml:"version_id" json:"id"`
		Revision string `yaml:"upstream_version" json:"revision"`
		Metadata struct {
			License   string `yaml:"license_id" json:"license"`
			Input     string `yaml:"input_window" json:"input"`
			Horizon   string `yaml:"forecast_horizon" json:"horizon"`
			Resources struct {
				GPU *int `yaml:"gpu_count" json:"gpu"`
			} `yaml:"resources" json:"resources"`
		} `yaml:"metadata" json:"metadata"`
	} `yaml:"versions" json:"versions"`
}

func readCatalogProduct(root, id string) catalogProduct {
	fallback := catalogProduct{ID: id}
	if !orders.ValidID(id) || filepath.Base(id) != id {
		return fallback
	}
	raw, err := os.ReadFile(filepath.Join(root, "atlas", "catalog", "products", id+".yaml"))
	var p catalogProduct
	if err != nil || yaml.Unmarshal(raw, &p) != nil || p.ID != id {
		return fallback
	}
	return p
}
