package handler

import (
	"context"
	"fmt"
	"strings"
)

const (
	ireneData      = "dpc_sri_geotiff"
	ireneModel     = "irene"
	ireneConverter = "irene_converter"
	irenePlatform  = "linux/amd64"
)

func ireneSource(id string) bool { return id == ireneData || id == "cma_radar" }

var offlineIreneID string

func ireneAMD64Image(image string) bool {
	return (offlineIreneID != "" && image == offlineIreneID) || image == "nib-irene-cma:bridge-v3" || image == "nib-ingestion:dpc-sri-geotiff-v1" ||
		image == "nib-irene-converter:local-v1" ||
		strings.HasPrefix(image, "ghcr.io/sinapse-inpe/irene-nowcast@sha256:")
}

func (s *Server) ireneLocalContainer(image string) *ResourceContainer {
	if s.Resources == nil || !ireneAMD64Image(image) {
		return nil
	}
	if m := s.Resources.Models["cma_radar"][ireneModel]; m != nil && m.Route != nil && m.Container.Image == image && m.Container.Build != nil {
		return &m.Container
	}
	if data := s.Resources.Data[ireneData]; data != nil && data.Container.Image == image && data.Container.Build != nil {
		return &data.Container
	}
	if converter := s.Resources.Models[ireneData][ireneConverter]; converter != nil && converter.Container.Image == image && converter.Container.Build != nil {
		return &converter.Container
	}
	return nil
}

func (s *Server) runForecastStages(dataID, modelID, directory string, execute func(string, ...string) error) (string, error) {
	args, err := s.modelCommandArgs(dataID, modelID, directory)
	if err == nil {
		err = execute(modelID, args...)
	}
	if err != nil || dataID != ireneData || modelID != ireneModel {
		return modelID, err
	}
	const stage = "convert-irene"
	args, err = s.modelCommandArgs(dataID, ireneConverter, directory)
	if err == nil {
		err = execute(stage, args...)
	}
	return stage, err
}

const ireneVolume = "irene-nib-test-artifacts"
const ireneBundle = "/app/artifacts/v1"

// Mount the cache separately during verification so its manifest can be
// compared with the trusted copy in the digest-pinned image.
func (s *Server) checkIreneVolume(ctx context.Context, model *ModelResource) error {
	if code, _, err := s.docker(ctx, "volume", "inspect", ireneVolume); err != nil || code != 0 {
		return fmt.Errorf("IRENE cache unavailable. Select Prepare model in Model Hub")
	}
	const check = `cmp -s /cache/manifest.json /app/artifacts/v1/manifest.json && sha256sum /cache/irene.pt`
	code, out, err := s.docker(ctx, "run", "--rm", "--pull", "never", "--platform", irenePlatform, "--network", "none", "--read-only", "-v", ireneVolume+":/cache:ro", "--entrypoint", "/bin/sh", model.Container.Image, "-ec", check)
	if err != nil {
		return err
	}
	if code != 0 || !strings.HasPrefix(string(out), model.Weights.SHA256+"  ") {
		return fmt.Errorf("IRENE cache is incomplete or failed verification. Select Prepare model in Model Hub")
	}
	return nil
}

// Only explicit preparation may access the upstream weight service.
func (s *Server) prepareIreneVolume(ctx context.Context, model *ModelResource) error {
	if _, err := s.ensureImage(ctx, model.Container.Image); err != nil {
		return err
	}
	if s.checkIreneVolume(ctx, model) == nil {
		return nil
	}
	// Docker seeds a new named volume from the image directory, preserving
	// permissions for the image's unprivileged downloader.
	code, out, err := s.docker(ctx, "run", "--rm", "--pull", "never", "--platform", irenePlatform, "--network", "none", "-v", ireneVolume+":"+ireneBundle, "--entrypoint", "/bin/true", model.Container.Image)
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("IRENE volume initialization failed: %s", strings.TrimSpace(string(out)))
	}
	s.updateResourceItem(resourceItem{Kind: "weight", ID: ireneModel, Status: "preparing", Message: "Downloading and verifying IRENE weights in Docker…"})
	// The downloader reads and deserializes a checkpoint. Always use the
	// manifest from the pinned image, even if the volume predates this build.
	const prepare = `from pathlib import Path
import json, shutil, tempfile
from irene_nowcast import weights
bundle = Path("/cache")
manifest = Path("/app/artifacts/v1/manifest.json")
spec = json.loads(manifest.read_text())
cached = bundle / "manifest.json"
if cached.exists() and json.loads(cached.read_text()) != spec:
    raise RuntimeError("The IRENE cache belongs to a different image version.")
if not cached.exists():
    shutil.copyfile(manifest, cached)
source = spec["source"]
revision = "39d3c0fbee04207bac193a8bd8ea35120c63f1f5"
url = f"{source['url']}/resolve/{revision}/{source['name']}"
with tempfile.TemporaryDirectory(dir=bundle) as tmp:
    checkpoint = Path(tmp) / source["name"]
    weights.download(url, checkpoint, source["sha256"], 120)
    raise SystemExit(weights.main(["--bundle", str(bundle), "--checkpoint", str(checkpoint)]))
`
	code, out, err = s.docker(ctx, "run", "--rm", "--pull", "never", "--platform", irenePlatform, "-v", ireneVolume+":/cache", "--entrypoint", "/opt/venv/bin/python", model.Container.Image, "-c", prepare)
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("IRENE preparation failed: %s", strings.TrimSpace(string(out)))
	}
	return s.checkIreneVolume(ctx, model)
}

func taskComposition(service map[string]any, mounts []string) map[string]any {
	document := map[string]any{"services": map[string]any{"task": service}}
	for _, mount := range mounts {
		if mount == ireneVolume+":"+ireneBundle+":ro" {
			document["volumes"] = map[string]any{ireneVolume: map[string]bool{"external": true}}
		}
	}
	return document
}
