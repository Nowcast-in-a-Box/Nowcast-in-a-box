package handler

import "testing"

func TestLocalModelMetadata(t *testing.T) {
	p := readCatalogProduct("..", "nowcastnet-cma")
	if p.Maturity == "" || len(p.Versions) < 2 || p.Versions[0].Metadata.License == "" {
		t.Fatalf("missing product: %+v", p)
	}
	if m := readCatalogProduct(t.TempDir(), "absent"); m.ID != "absent" || m.Maturity != "" || len(m.Versions) > 0 {
		t.Fatal(m)
	}
}
