package handler

import (
	"context"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"path/filepath"
	"strings"
	"time"
)

type desktopModelStatus struct {
	DataID     string `json:"data_id"`
	ID         string `json:"id"`
	State      string `json:"state"`
	Message    string `json:"message,omitempty"`
	WeightFile string `json:"weight_file,omitempty"`
}

func (s *Server) handleModelStatus(w http.ResponseWriter, r *http.Request) {
	if err := s.resourceFailure(); err != nil {
		runtimeError(w, 503, err)
		return
	}
	requested := r.URL.Query().Get("data_id")
	if requested != "" {
		if _, err := s.dataResource(requested); err != nil {
			runtimeError(w, 404, err)
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	dockerErr := s.imageDaemonReady(ctx)
	images := map[string]bool{}
	s.resourcesMu.Lock()
	activeDataset := s.executionDataID
	preparing := s.preparingResources
	items := append([]resourceItem(nil), s.currentResources.Execution.Items...)
	s.resourcesMu.Unlock()
	weights := map[string]resourceItem{}
	for _, item := range items {
		if item.Kind == "weight" {
			weights[item.ID] = item
		}
	}

	statuses := []desktopModelStatus{}
	for _, data := range s.Resources.DataSources() {
		if requested != "" && data.ID != requested {
			continue
		}
		for _, id := range s.Resources.ModelIDs(data.ID) {
			if data.ID == ireneData && id == ireneConverter {
				continue
			}
			irene := ireneSource(data.ID) && id == ireneModel
			model, _ := s.modelResource(data.ID, id)
			state := desktopModelStatus{DataID: data.ID, ID: id, State: "installable"}
			progress := weights[id]
			if preparing && data.ID == activeDataset && progress.Status == "preparing" {
				state.State, state.Message = "preparing", progress.Message
				statuses = append(statuses, state)
				continue
			}
			if !model.Weights.Embedded && model.Weights.Status != "not_required" {
				state.WeightFile = model.Weights.File
				path, _ := s.weightPath(data.ID, id)
				weightErr := verifyWeight(path, model.Weights.SHA256)
				if irene && weightErr != nil && dockerErr == nil {
					weightErr = s.checkIreneVolume(ctx, model)
					if weightErr != nil {
						state.Message = "Prepare model downloads and verifies weights once in Docker. Forecasts run offline."
						if data.ID == activeDataset && progress.Status == "failed" {
							state.Message = progress.Message
						}
						statuses = append(statuses, state)
						continue
					}
				}
				if weightErr != nil && s.currentConfig().Paths.WeightSource == "" {
					state.State, state.Message = "needs_weights", "Choose the weight file published for this model."
					if irene {
						state.Message = "Import a local irene.pt file that matches the pinned SHA-256."
					}
					statuses = append(statuses, state)
					continue
				} else if weightErr != nil {
					state.Message = "Prepare to copy and verify the weight from the configured source."
					statuses = append(statuses, state)
					continue
				}
			}
			if dockerErr != nil || ctx.Err() != nil {
				state.State, state.Message = "unavailable", "Start Docker and refresh model status."
			} else {
				present, checked := images[model.Container.Image]
				if !checked {
					present = s.imagePresent(ctx, model.Container.Image)
					images[model.Container.Image] = present
				}
				if irene && present && data.ID == ireneData {
					converter := s.Resources.Models[data.ID][ireneConverter]
					present = converter != nil && s.imagePresent(ctx, converter.Container.Image) && s.imagePresent(ctx, data.Container.Image)
					if !present {
						state.Message = "Prepare the DPC reader and ensemble converter."
					}
				}
				if present {
					state.State, state.Message = "ready", "Available locally. Files are checked again when a forecast starts."
				}
			}
			if data.ID == activeDataset && progress.Status == "failed" && model.Weights.Embedded {
				state.State, state.Message = "installable", progress.Message
			}
			statuses = append(statuses, state)
		}
	}
	writeJSON(w, 200, map[string]any{"models": statuses, "docker_ready": dockerErr == nil})
}

func (s *Server) handleImportModelWeight(w http.ResponseWriter, r *http.Request) {
	dataID, modelID := r.PathValue("dataset"), r.PathValue("model")
	model, err := s.modelResource(dataID, modelID)
	if err != nil {
		runtimeError(w, 404, err)
		return
	}
	if model.Weights.Embedded || model.Weights.Status == "not_required" {
		runtimeError(w, 409, fmt.Errorf("this model does not accept a separate weight file"))
		return
	}
	name := model.Weights.File
	if name == "" || name == "." || name == ".." || filepath.Base(name) != name || strings.ContainsAny(name, `/\`) {
		runtimeError(w, 500, fmt.Errorf("invalid weight filename in the model manifest"))
		return
	}
	contentType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if contentType != "application/octet-stream" {
		runtimeError(w, 415, fmt.Errorf("select a local weight file"))
		return
	}
	if _, err := s.lockSettings(); err != nil {
		runtimeError(w, 409, err)
		return
	}
	// Keep preparation and execution out of this import without blocking status reads.
	s.resourcesMu.Unlock()
	s.jobsMu.Unlock()
	defer s.recoveryMu.Unlock()
	defer s.imageMu.Unlock()
	target, err := s.weightPath(dataID, modelID)
	if err != nil {
		runtimeError(w, 404, err)
		return
	}
	reader := http.MaxBytesReader(w, r.Body, 8<<30)
	defer reader.Close()
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Minute)
	defer cancel()
	if err := writeModelWeight(ctx, target, model.Weights.SHA256, reader, nil); err != nil {
		var sizeErr *http.MaxBytesError
		if errors.As(err, &sizeErr) {
			runtimeError(w, 413, fmt.Errorf("the weight file exceeds the 8 GiB import limit"))
			return
		}
		runtimeError(w, 422, err)
		return
	}
	writeJSON(w, 200, map[string]string{"weight_file": model.Weights.File, "state": "verified"})
}
