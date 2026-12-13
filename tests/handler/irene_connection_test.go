package handler_test

import "testing"

func TestIreneCMAConnection(t *testing.T) {
	r := testResources(t)
	native, ok := r.ModelByID("dpc_sri_geotiff", "irene")
	if !ok || native.Route != nil {
		t.Fatal("missing native IRENE")
	}
	m, ok := r.ModelByID("cma_radar", "irene")
	if !ok || m.Route == nil || m.Route.Profile != "cma-irene-v1" || m.Route.Unit != "dBZ" || m.Route.Notice == "" {
		t.Fatal("missing CMA adapter metadata")
	}
	if m.Weights != native.Weights || m.Container.Image == native.Container.Image || m.Container.Build == nil {
		t.Fatal("connection should share weights but use its own adapter")
	}
	if _, ok := r.ModelByID("sevir", "irene"); ok {
		t.Fatal("unsupported VIL input exposed")
	}
	if _, ok := r.ModelByID("cma_radar", "irene_converter"); ok {
		t.Fatal("internal stage exposed")
	}
}
