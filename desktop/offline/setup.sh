#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/Applications/Docker.app/Contents/Resources/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"
fail(){ echo "ERROR - $*" >&2; exit 1; }
[[ "$(uname -m)" == arm64 ]] || fail "Open in a native Apple Silicon terminal."
command -v docker >/dev/null || fail "Install and start Docker Desktop first."
endpoint="${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}"
[[ "$(docker context inspect --format '{{.Endpoints.docker.Host}}')" == unix://* ]] || fail "Select Docker Desktop."
[[ "$endpoint" == unix://* ]] || fail "Select a local Docker Desktop context."
docker info >/dev/null || fail "Start Docker Desktop and wait for the engine."
docker compose version
echo "Checking package integrity. This can take a few minutes."
codesign --verify --deep "NiB Desktop.app"
shasum -a 256 -c SHA256SUMS | awk '!/: OK$/ {print}' || fail "Checksum error. Extract a clean copy."
V=irene-nib-test-artifacts
I=sha256:9349cd849389348925adbb7546a6ad82a8b271844c48b9fdb587c6ec2f84cf09
W=68125f9b7b339fa2b0103ae013f8b1a6ca484cb7a3adf2a15f12e0e8e7b06574
missing=0
while read -r ref id arch; do
  actual=$(docker image inspect --format '{{.Id}}' "$ref" 2>/dev/null || true)
  if [[ -z "$actual" ]]; then echo "Missing $ref"; missing=1
  elif [[ "$actual" != "$id" ]]; then fail "Different image already present for $ref. Use a clean Docker profile."
  fi
done < Docker/images.txt
if [[ $missing == 1 ]]; then
  [[ "$1" == install ]] || fail "Run Install.command first."
  for file in Docker/images.tar.gz Docker/irene.tar.gz; do docker load -i "$file"; done
fi
while read -r ref id arch; do
  [[ "$(docker image inspect --format '{{.Id}}' "$ref")" == "$id" ]] || fail "Cannot resolve $ref. Use Docker Desktop with the containerd image store."
  echo "Ready $ref ($arch)"
done < Docker/images.txt
run=(docker run --rm --pull never --platform linux/amd64 --network none --read-only)
"${run[@]}" --entrypoint /bin/true "$I" || fail "Enable amd64 emulation in Docker Desktop."
if ! docker volume inspect "$V" >/dev/null 2>&1; then
  [[ "$1" == install ]] || fail "Run Install.command to install the IRENE weights."
  docker volume create "$V"
  gzip -dc Models/irene.tar.gz | "${run[@]}" -i --user 0:0 -v "$V:/cache" --entrypoint /bin/sh "$I" -ec 'cd /cache && test ! -e irene.pt && test ! -e manifest.json && tar xf - manifest.json irene.pt && chmod 644 manifest.json irene.pt'
fi
"${run[@]}" -v "$V:/cache:ro" --entrypoint /bin/sh "$I" -ec 'cmp /cache/manifest.json /app/artifacts/v1/manifest.json && sha256sum /cache/irene.pt' | grep -q "^$W  " || fail "Existing IRENE cache is invalid. No existing files were replaced."
echo "Testing the bundled CMA sample without network access..."
docker run --rm --pull=never --network none --read-only --tmpfs /tmp \
  --mount "type=bind,src=$PWD/Sample-Data/CMA-Radar/20260701/CREF,dst=/inputs/data,readonly" \
  nib-reader-inspect:local-v2 --dataset cma_radar --data /inputs/data
echo "Ready. Open NiB Desktop.app and follow README.md."
