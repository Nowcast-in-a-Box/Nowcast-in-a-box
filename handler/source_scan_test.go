package handler

import (
	"encoding/binary"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestSourceThumbnail(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sample.bin")
	b := make([]byte, 256)
	binary.LittleEndian.PutUint32(b[148:], 2)
	binary.LittleEndian.PutUint32(b[152:], 1)
	if err := os.WriteFile(path, append(b, 255, 255, 44, 1), 0600); err != nil {
		t.Fatal(err)
	}
	g, err := crefThumbnail(path)
	if err != nil {
		t.Fatal(err)
	}
	pixels := g["pixels"].([]byte)
	if len(pixels) != 2 || pixels[0] != 0 || pixels[1] != 31 {
		t.Fatal(pixels)
	}
	if err := os.WriteFile(path, b, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := crefThumbnail(path); err == nil {
		t.Fatal("accepted truncated data")
	}
}

func TestSourceScanAcrossMidnight(t *testing.T) {
	root := t.TempDir()
	cfg := DefaultConfig()
	cfg.DataRoots = map[string]string{"dpc_sri_geotiff": root}
	cfg.Paths.Resources = ".."
	s := NewServer(cfg)
	for _, file := range []string{"dpc_sri.202607012355.tif", "dpc_sri.202607020005.tif", "dpc_sri.202607020005.tiff", "dpc_sri.202607022500.tif"} {
		if err := os.WriteFile(filepath.Join(root, file), []byte("metadata only"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest("POST", "/v1/datasets/dpc_sri_geotiff/scan", nil)
	req.SetPathValue("dataset", "dpc_sri_geotiff")
	rec := httptest.NewRecorder()
	s.handleSourceScan(rec, req)
	var got struct{ Frames, Expected, Duplicates, Invalid int }
	if json.Unmarshal(rec.Body.Bytes(), &got) != nil || got.Frames != 2 || got.Expected != 3 || got.Duplicates != 1 || got.Invalid != 1 {
		t.Fatal(rec.Body.String())
	}
}
