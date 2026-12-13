package handler_test

import (
	"github.com/Nowcast-in-a-Box/Nowcast-in-a-box/handler"
	"testing"
)

func TestIreneDomain(t *testing.T) {
	r := testResources(t)
	for _, tc := range []struct {
		models, extra string
		valid         bool
	}{
		{"irene", ", width_km: 512, height_km: 320, resolution_km: 1", true},
		{"irene", "", true},
		{"irene", ", width_km: 512", false},
		{"irene", ", width_km: 513, height_km: 320", false},
		{"irene", ", width_km: 512, height_km: 320, resolution_km: 3", false},
		{"irene, nowcastnet", ", width_km: 512, height_km: 320", false},
	} {
		raw := []byte("schema_version: nib.order.v1\norder_id: rect\ndata_id: cma_radar\nevent_id: '20260701'\nsample_starts: ['2026-07-01T21:54:00Z']\nmodels: [" + tc.models + "]\nregion: {center_lon: 118, center_lat: 32" + tc.extra + "}\n")
		_, req, err := handler.ParseOrder(raw, r, 32)
		if (err == nil) != tc.valid {
			t.Fatalf("%v: %v", tc, err)
		}
		if tc.valid && tc.extra != "" && (req.WidthKM != 512 || req.HeightKM != 320) {
			t.Fatal(req)
		}
	}
}
