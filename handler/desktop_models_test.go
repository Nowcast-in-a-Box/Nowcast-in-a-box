package handler

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestDesktopModelStatusAndVerifiedWeightImport(t *testing.T) {
	resources, err := LoadResources("..")
	if err != nil {
		t.Fatal(err)
	}
	model := resources.Models["sevir"]["nowcastnet"]
	valid := "verified weight for this test"
	model.Weights.SHA256 = fmt.Sprintf("%x", sha256.Sum256([]byte(valid)))
	runner := &imageTestRunner{present: map[string]bool{model.Container.Image: true}}
	server := &Server{Config: Config{Paths: Paths{Artifacts: t.TempDir()}}, Resources: resources, Runner: runner}
	assertState := func(want string) {
		t.Helper()
		response := httptest.NewRecorder()
		server.handleModelStatus(response, httptest.NewRequest(http.MethodGet, "/v1/models/status?data_id=sevir", nil))
		var result struct{ Models []desktopModelStatus }
		if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		for _, item := range result.Models {
			if item.ID == model.ID {
				if item.State != want {
					t.Fatalf("state %q, expected %q", item.State, want)
				}
				return
			}
		}
		t.Fatal("model not returned")
	}
	importWeight := func(data string, code int) {
		t.Helper()
		request := httptest.NewRequest(http.MethodPost, "/v1/models/sevir/nowcastnet/weights", strings.NewReader(data))
		request.Header.Set("Content-Type", "application/octet-stream")
		request.SetPathValue("dataset", "sevir")
		request.SetPathValue("model", "nowcastnet")
		response := httptest.NewRecorder()
		server.handleImportModelWeight(response, request)
		if response.Code != code {
			t.Fatalf("import status %d: %s", response.Code, response.Body.String())
		}
	}
	assertState("needs_weights")
	importWeight(valid, 200)
	assertState("ready")
	importWeight("wrong weight", 422)
	target, err := server.weightPath("sevir", "nowcastnet")
	if err != nil {
		t.Fatal(err)
	}
	bytes, err := os.ReadFile(target)
	if err != nil || string(bytes) != valid {
		t.Fatalf("bad import replaced the verified weight: %q, %v", bytes, err)
	}
	delete(runner.present, model.Container.Image)
	assertState("installable")
}
