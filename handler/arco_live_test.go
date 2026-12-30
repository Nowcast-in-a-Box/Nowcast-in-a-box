package handler

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestArcoLiveWindowAcrossMidnight(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	folder := arcoFolder()
	if err := os.MkdirAll(folder, 0700); err != nil {
		t.Fatal(err)
	}
	s := NewServer(DefaultConfig())
	check := func(name, expected string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(folder, name+".npy"), nil, 0600); err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		s.handleArco(w, httptest.NewRequest("GET", "/v1/arco-live", nil))
		var state struct{ Start string }
		if err := json.Unmarshal(w.Body.Bytes(), &state); err != nil || state.Start != expected {
			t.Fatalf("window %s: %s", name, w.Body.String())
		}
	}
	check("2026-12-26T2350", "")
	check("2026-12-27T0000", "")
	check("2026-12-27T0005", "")
	check("2026-12-26T2355", "2026-12-26T23:55:00Z")
	check("2026-12-27T0015", "2026-12-26T23:55:00Z")
}
