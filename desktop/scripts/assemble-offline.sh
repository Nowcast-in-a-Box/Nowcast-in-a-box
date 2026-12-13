#!/bin/bash
set -euo pipefail
src=$(cd "${1:?Pass the offline assets directory}" && pwd)
out=$(cd "${2:?Pass an existing output directory}" && pwd)
cd "$(dirname "$0")/.."
app="dist/mac-arm64/NiB Desktop.app"
release=$(node -p "require('./package.json').version")
name="NiB-Desktop-$release-macOS-arm64"
kit="$out/$name"
[[ $(cat "$app/Contents/Resources/nib/offline.flag") == "$release" ]]
[[ ! -e "$kit.zip" ]]
mkdir "$kit"
ditto offline "$kit"
ditto "$app" "$kit/NiB Desktop.app"
codesign --force --deep --sign - "$kit/NiB Desktop.app"
codesign --verify --deep "$kit/NiB Desktop.app"
while read -r hash file; do
  mkdir -p "$kit/$(dirname "$file")"
  cp "$src/$file" "$kit/$file"
done < offline/assets.sha256
cd "$kit"
shasum -a 256 -c assets.sha256 | awk '!/: OK$/ {print}'
find . -type f ! -name SHA256SUMS ! -name .DS_Store -print0 | xargs -0 shasum -a 256 > SHA256SUMS
cd "$out"
zip -0 -qry "$name.zip" "$name" -x '*/.DS_Store'
unzip -tq "$name.zip"
shasum -a 256 "$name.zip" > "$name.zip.sha256"
