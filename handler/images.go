package handler

import (
	"context"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// imagePullTimeout is deliberately longer than a normal request: the first
// diagnostics pull can take several minutes on a cold Docker cache.
const imagePullTimeout = 15 * time.Minute

var imagePrefixPattern = regexp.MustCompile(`^[a-z0-9]+(?:[.-][a-z0-9]+)*(?::[0-9]{1,5})?(?:/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*$`)

func normalizeImagePrefix(value string) (string, error) {
	value = strings.TrimSuffix(strings.TrimSpace(value), "/")
	if value != "" && !imagePrefixPattern.MatchString(value) {
		return "", fmt.Errorf("image registry/mirror must be a registry[/namespace] prefix without a scheme, credentials, tag, or shell syntax")
	}
	return value, nil
}

func (s *Server) imageDaemonReady(ctx context.Context) error {
	probe, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := probe.Err(); err != nil {
		return err
	}
	code, out, err := s.docker(probe, "info", "--format", "{{.ServerVersion}}")
	if err != nil || code != 0 {
		return fmt.Errorf("Docker is unavailable; start Docker and retry: %v %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

// qualifyImage adds a registry prefix unless the manifest already carries a
// fully-qualified image reference. A manifest keeps the short local tag so
// existing Compose definitions and locally built images remain compatible.
func qualifyImage(image, registry string) string {
	registry = strings.TrimSuffix(strings.TrimSpace(registry), "/")
	if registry == "" {
		return ""
	}
	if strings.Contains(image, "/") {
		first := strings.SplitN(image, "/", 2)[0]
		if strings.ContainsAny(first, ".:") || first == "localhost" {
			return image
		}
	}
	return registry + "/" + image
}

func (s *Server) imageCandidates(image string) []string {
	config := s.currentConfig()
	if config.Runtime.ImageOverride != "" {
		return []string{qualifyImage(image, config.Runtime.ImageOverride)}
	}
	source, err := normalizeImageSource(config.Runtime.ImageSource)
	if err != nil {
		source = "auto"
	}
	official := qualifyImage(image, config.Runtime.ImageRegistry)
	mirror := qualifyImage(image, config.Runtime.ImageMirror)
	var candidates []string
	add := func(value string) {
		if value == "" {
			return
		}
		for _, existing := range candidates {
			if existing == value {
				return
			}
		}
		candidates = append(candidates, value)
	}
	switch source {
	case "official":
		add(official)
	case "mirror":
		add(mirror)
	default:
		add(official)
		add(mirror)
	}
	return candidates
}

// remoteImage returns the first configured source for status messages.
func (s *Server) remoteImage(image string) string {
	candidates := s.imageCandidates(image)
	if len(candidates) == 0 {
		return ""
	}
	return candidates[0]
}

func (s *Server) imagePresent(ctx context.Context, image string) bool {
	if image == "" {
		return false
	}
	code, _, err := s.docker(ctx, "image", "inspect", image)
	return err == nil && code == 0
}

// ensureImage tries the configured source candidates in order and tags a
// successful pull under the local manifest name. The image mutex prevents the
// startup diagnostics pull and a simultaneous Validate from downloading the
// same image twice.
func (s *Server) ensureImage(ctx context.Context, image string) (string, error) {
	s.imageMu.Lock()
	defer s.imageMu.Unlock()

	if err := ctx.Err(); err != nil {
		return "", err
	}
	if image == "" {
		return "", fmt.Errorf("image is not configured")
	}
	if s.imagePresent(ctx, image) {
		return "", nil
	}
	if (image == "nib-reader-cma-radar:desktop-live-v2" || image == "nib-reader-cma-radar:desktop-live-v4") && s.Resources != nil {
		root := s.Resources.Root
		recipe := "adapters/cma_radar/Dockerfile.desktop"
		if !s.imagePresent(ctx, "nib-reader-cma-radar:local-v1") {
			recipe = "adapters/cma_radar/Dockerfile"
		}
		code, out, err := s.docker(ctx, "build", "-f", filepath.Join(root, recipe), "-t", image, root)
		if code != 0 || err != nil {
			return "", fmt.Errorf("build live radar reader: %v %s", err, strings.TrimSpace(string(out)))
		}
		return image, nil
	}
	if image == "nib-opera:desktop-2" && s.Resources != nil {
		root := s.Resources.Root
		code, out, e := s.docker(ctx, "build", "-f", filepath.Join(root, "adapters/mlcast_opera_plus_it_vmi/Dockerfile.desktop"), "-t", image, root)
		if code != 0 || e != nil {
			return "", fmt.Errorf("build OPERA runtime: %v %s", e, out)
		}
		return image, nil
	}
	if container := s.ireneLocalContainer(image); container != nil {
		build := container.Build
		root := s.Resources.Root
		code, out, err := s.docker(ctx, "build", "--platform", irenePlatform, "-f", filepath.Join(root, build.Dockerfile), "-t", image, filepath.Join(root, build.Context))
		if code != 0 || err != nil {
			return "", fmt.Errorf("could not build %s: %v %s", image, err, strings.TrimSpace(string(out)))
		}
		return image, nil
	}
	candidates := s.imageCandidates(image)
	if len(candidates) == 0 {
		return "", fmt.Errorf("image %s is missing and neither runtime.image_registry nor runtime.image_mirror is configured", image)
	}
	var failures []string
	for _, remote := range candidates {
		if err := s.imageDaemonReady(ctx); err != nil {
			return "", err
		}
		pull := []string{"pull"}
		if ireneAMD64Image(image) {
			pull = append(pull, "--platform", irenePlatform)
		}
		code, out, err := s.docker(ctx, append(pull, remote)...)
		if err != nil {
			failures = append(failures, fmt.Sprintf("%s: %v (%s)", remote, err, strings.TrimSpace(string(out))))
			continue
		}
		if code != 0 {
			failures = append(failures, fmt.Sprintf("%s: %s", remote, strings.TrimSpace(string(out))))
			continue
		}
		if remote != image {
			code, out, err = s.docker(ctx, "tag", remote, image)
			if err != nil || code != 0 {
				failures = append(failures, fmt.Sprintf("tag %s as %s: %v %s", remote, image, err, strings.TrimSpace(string(out))))
				continue
			}
		}
		return remote, nil
	}
	return "", fmt.Errorf("could not pull %s: %s", image, strings.Join(failures, "; "))
}

// imageCheck is the Validate-time image gate. A missing image is pulled (and
// tagged) before the selected window or model is admitted.
func (s *Server) imageCheck(ctx context.Context, image, id string, label string) Check {
	if s.imagePresent(ctx, image) {
		return Check{ID: id, OK: true, Message: label + " image is ready"}
	}
	remote, err := s.ensureImage(ctx, image)
	if err != nil {
		return Check{ID: id, OK: false, Message: label + " image unavailable: " + err.Error()}
	}
	if remote == "" {
		return Check{ID: id, OK: true, Message: label + " image is ready"}
	}
	return Check{ID: id, OK: true, Message: label + " image was pulled from " + remote}
}
