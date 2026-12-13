# NiB Desktop 2.0 Alpha 1

The Electron app uses the local Go Handler, Atlas declarations, Docker runtime, and diagnostics viewer from NiB v0.0.13. The browser console and command-line tools are still available.

## Launch from source

Install Go 1.22 or newer, Node.js/npm, and Docker. Start Docker for reader discovery, inference, and diagnostics.

```sh
git submodule update --init --recursive
npm --prefix desktop ci
npm --prefix desktop run dev
```

The build prepares the Handler and runtime resources under `desktop/build/`. Electron starts the Handler on demand and checks that the running build uses the same local profile and Desktop console version. Closing Electron leaves the Handler and its jobs running.

An existing NiB Handler may already occupy the default ports 8765–8767. Let its active jobs finish and use the original launcher to stop that Handler before starting this build. Electron keeps orders, settings, and runs in its user data directory. On macOS this is normally `~/Library/Application Support/nib-desktop/`.

## Run a forecast

1. In **Overview**, choose **Set up demo**. Select a local CMA Radar sample folder if prompted. The demo selects a runnable UTC window and the catalogue's NowcastNet model. Demo data is not bundled.
2. In **Workflows**, **New workflow** starts a custom configuration. Choose the dataset, date, windows, compatible models, and region as applicable. **Advanced settings** contains diagnostics and saved YAML export. Existing YAML orders can be imported from the workflow library.
3. **Validate draft** checks the order. **Check readiness** checks the local runtime and inputs. Use **Save workflow** to keep the setup for another run. **Review & run** shows the current draft, then submits it to the Handler, which validates and freezes the run configuration.
4. **Runs** shows execution stages, status, logs and the frozen configuration. **Visualise** opens a saved map. **Verification** opens existing per-run diagnostics. If a run has saved forecasts, use **Configure diagnostics** to generate missing outputs.
5. **Data Sources** manages saved folders. **Model Hub** displays compatibility and model readiness. **Settings → System and troubleshooting** contains image registry preferences and Handler controls.

Per-run cancellation, cross-run map comparison, verified live-feed status, and independent verification batches are outside Phase 1.

## Compare forecast maps

Open **Visualise** to see the latest saved map by UTC forecast issue time. Use the issue-time selector to open an earlier cycle, or choose **Forecast Comparison**. Select the primary forecast and a reference forecast from any saved run, or select **Matching observations** to use the observations stored with the primary forecast.

- **Side by side** shows two maps with linked pan and zoom.
- **Observations** places the forecast and its matching observations on a single map with a movable swipe divider.
- **Blend** overlays the reference on the forecast. Adjust **Reference opacity** to control how much of the reference you see.

The time slider uses the primary forecast's valid times in UTC. The viewer shows the issue time and lead of each forecast independently. A missing reference frame is reported at the selected time. The maps require overlapping coverage and matching variables, units, and color scales. To make older stored forecasts available for comparison, generate visualization in the run's diagnostics.

## View verification

**Verification** opens the latest issue time with stored verification. Choose another issue time to filter the metric chart and table to that cycle. Choose **Calculate all 11 metrics** to verify the saved forecasts and observations for that run, including all stored cycles in a batch. **Calculation settings** lets you adjust thresholds and FSS half-window sizes. The metric chips show which scores are already calculated. Use **Runs → Configure diagnostics** to calculate a custom subset.

## Test and package

```sh
go test ./...
go vet ./...
npm --prefix desktop test
CSC_IDENTITY_AUTO_DISCOVERY=false npm --prefix desktop run pack
```

The macOS command builds an unsigned unpacked app under `desktop/dist/`. Build native installers independently on macOS, Windows, and Linux. Signing, notarization, and installation testing are required before distributing builds.

## Alpha 1 local freeze

Tag `desktop-v2.0.0-alpha.1` tracks the source on `feat/desktop-2.0`. Base product NiB v0.0.13, Atlas 3795c42d6d55c3c19d9a72ff11b8c50c5c42fce0. The UI, Handler version check, CMA live reader, asynchronous verification, workflow editor, model connections and offline fixes through Phase 1.27 are included. Quit older desktop builds and stop their Handler through the original launcher before changing versions.

### Rebuild the Apple Silicon offline kit

Use a recursive checkout. Tested with Go 1.25.6, Node 24.13.0 and npm 11.6.2. Run these commands at the repository root. Build dependencies may require network access.

```sh
git submodule update --init --recursive
npm --prefix desktop ci
npm --prefix desktop test
CSC_IDENTITY_AUTO_DISCOVERY=false npm --prefix desktop run pack:offline
mkdir -p ../outputs
desktop/scripts/assemble-offline.sh "$NIB_OFFLINE_ASSETS" ../outputs
```

Set NIB_OFFLINE_ASSETS to an extracted trusted Phase 1.26 or Alpha 1 kit with its original Docker, Models and Sample-Data folders. The assembler copies only the 243 files in offline/assets.sha256, checks their hashes and refuses an existing output. Keep the original kit as the binary dependency archive. Rebuilding upstream third-party images from source is outside this freeze. Docker Desktop is required separately. The app is locally signed and not notarized. See [installation and limitations](offline/README.md).

The offline release stamps the Handler and shell with a distinct offline identity. The build obtains the IRENE image ID from offline/Docker/images.txt. It leaves the source registry reference unchanged. Missing inspection images require local installation instead of an implicit Docker build. The standard pack command retains the online runtime. Both modes use the same local profile.

### Validation record

Full scripts/run-tests.sh precheck passed with Ruff, Go vet, Go tests and Python suites (210 adapters/runtime, 658 verification and 190 visualization passed, 46 skipped in total). Eight Electron tests passed. Local offline ZIP integrity, signature, nine image IDs, IRENE cache and a network-disabled CMA sample probe passed on a populated Docker Desktop host. Clean-machine installation and a fresh three-model forecast with the final Alpha ZIP remain unverified. Earlier Phase 1.27 testing on another Mac predates this rebuild.
