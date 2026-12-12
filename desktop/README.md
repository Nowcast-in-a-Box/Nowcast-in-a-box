# NiB Desktop 2.0 · Phase 1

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
