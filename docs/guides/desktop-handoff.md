# NiB Desktop handoff

Open the application to see the local startup panel. **Handler** shows whether Desktop can reach the Go service. **Docker** shows whether that service can reach its configured Docker daemon. The Doctor checks also report CMA sample availability and the diagnostics/execution resources. Start Docker Desktop on macOS or Windows, or the Docker service on Linux, then select **Check again**. Choose **Create local demo** to generate a synthetic CMA window and a runnable `nib-synthetic-demo` pipeline, then **Prepare demo resources**. Use **Open workbench** to configure pipelines while Docker is offline. **Workbench → Startup status** returns to the checks.

## Build and start from a checkout

From the repository root, initialize the pinned submodule and build the binary for the current OS. The following commands use Bash, including Git Bash on Windows. CI uses Node 24 and the Go version in `go.mod`.

```sh
git submodule update --init --recursive
bash scripts/build-handler.sh "bin/nib-handler$(go env GOEXE)"
npm --prefix desktop ci
npm --prefix desktop start
```

Development uses the root `config.yaml`. Installed builds create `config.yaml` in Electron's per-user application data directory. The default `orders/`, `runs/` and `artifacts/` directories resolve relative to that file. The initial `cma-local` pipeline comes from `docs/examples/order.example.yaml`. Select sample times for your own data before starting a run. To use a separate existing configuration, set `NIB_CONFIG` to its absolute path before launch.

## Walk through the workbench

1. In **Pipelines**, clone `cma-local` under a new ID. Choose the dataset, one of its packaged models, and diagnostics. Save the clone. You can do this with Docker offline. To choose the event and UTC sample starts at execution time, leave both empty.
2. In **Settings**, choose the matching local dataset folder. Check the image registry and, with Docker running, list the installed NiB images.
3. In **Execution**, choose the clone and fill in the event and UTC sample starts. Review the checks and start the run. The Handler records the effective inputs with the run and preserves the pipeline defaults.
4. In **Visualization**, select the pipeline and choose the run by reference time. Open the report in the same window. Use Back to return to the list. The page identifies runs with a partial report or no report yet.

## How the parts connect

`desktop/main.cjs` opens `startup.html` from the application bundle. `desktop/handler.cjs` launches the packaged Go binary with `desktop -config <path>`. The Go service reports its loopback address after startup or discovery of an existing instance. Desktop checks `/v1/identity`, then reads `docker` from `/v1/status`. The workbench and browser share the HTML in `handler/internal/console/console_page.html`. Models and diagnostics run in Docker. Each run has a directory under the configured runs path. See the [Handler lifecycle guide](handler-lifecycle.md).

If startup fails, read the message in the startup panel. Check the selected config file, the packaged binary, and whether another application occupies either configured listener. When the instance is busy, finish its active work and close Desktop again. An attached Handler continues under its original owner.

## Build and verify an installer

Use **Desktop installers** in GitHub Actions and download the artifact matching your OS and CPU. Extract the artifact, then open the DMG, Windows installer or Linux AppImage. On Linux, give the AppImage execute permission. For a local build, first build the Go executable as above, run `bash scripts/package-resources.sh` in a clean checkout, then run `npm --prefix desktop run dist`. The packaging script regenerates the local `resources/` staging directory.

To publish a versioned release, push a semantic tag such as `v0.2.0` on `main`. The release workflow builds the CLI runtime archives, calls the desktop matrix with that tag, verifies all six assets, and publishes SHA-256 checksums. Tags not on `main` and nonsemantic tags are rejected. The installers remain unsigned until signing is configured.

The workflow also exercises a real desktop window with a temporary profile and an isolated offline Docker context. It starts with a missing configuration, supplies a valid one, clicks **Check again**, creates the local synthetic demo, opens each workbench page, then closes the window and checks that all owned listener ports were released. To repeat the checkout smoke after building the native Handler, run `node desktop/test/smoke.cjs` (on headless Linux, use `xvfb-run -a`). The same flow runs against the packaged artifact with `node desktop/test/installed-smoke.cjs <app-executable> <resources-directory>`. Set `NIB_TEST_DATA_ROOT` to an absolute local dataset root to extend that installed-app test through a real Docker forecast and same-window report. This optional mode copies one local CMA `.bin` sample into a synthetic 26-frame window; it verifies the workflow, not forecast skill. The default test does not run a forecast.

For CI forecast evidence, dispatch **Desktop installers** with `real_forecast` enabled. On Linux this sets `NIB_TEST_SYNTHETIC_DEMO=true`, generates the demo without private sample data, builds the local forecast images, prepares the pinned diagnostics and `pysteps_lk` resources, runs the forecast, and opens its report in the installed app. Windows and macOS keep the normal installed-app smoke. GitHub's hosted Windows runner uses Windows Server with Windows containers only, so it cannot run the Linux forecast images; this is a CI-runner limitation, not a NiB Desktop requirement for users. Normal pull requests and releases keep the slower path disabled.

The workflow uploads test artifacts, not signed public releases. It targets each hosted runner's own CPU architecture. Use a native machine for each architecture you intend to distribute and complete the installed-app checks below before declaring it supported.

For handoff, record the revision, OS, CPU, installer filename and observed result for each check below.

1. Open the installed application with Docker stopped. Verify the startup window reports Handler connected, shows Docker guidance, and opens the four workbench pages.
2. Start Docker and choose **Check again**. Open Pipelines, configure a pipeline, and verify its saved settings in Execution. Run it against a configured local dataset. Open the run's report in Visualization.
3. Quit and reopen. Verify the saved pipeline and run are still visible. Repeat with an already-running Handler and confirm it remains reachable after the window closes.
4. Use a separate test config with a port occupied by a different service. Verify the startup window stays visible and explains which address failed. Free the test port and choose **Check again**.
5. Run `npm --prefix desktop test`, `go vet ./...` and `go test ./...` after changing the startup protocol. Record platform launches independently of automated test results.

## Verification record: 2026-12-06

Revision `320388591c2fc7cc90e650f3c647016d3492e977` passed the full local precheck and both GitHub Actions workflows.

| Check | Result | Evidence |
| --- | --- | --- |
| Local `scripts/run-tests.sh` | Passed | Ruff, Go vet/tests, 216 adapter/runtime tests, 658 verification tests, and 190 visualization tests passed; data-dependent tests skipped as reported by the runner. |
| Standard CI | Passed | [Run 47627129364](https://github.com/Nowcast-in-a-Box/Nowcast-in-a-box/actions/runs/47627129364) |
| macOS arm64 DMG | Native and installed smoke passed | [Desktop run 47627129375](https://github.com/Nowcast-in-a-Box/Nowcast-in-a-box/actions/runs/47627129375), artifact `nib-desktop-macOS-ARM64` (`NiB Desktop-0.1.0-arm64.dmg`, 126,685,679 bytes) |
| Windows x64 NSIS | Native and installed smoke passed | Same desktop run, artifact `nib-desktop-Windows-X64` (`NiB Desktop Setup 0.1.0.exe`, 127,403,129 bytes) |
| Linux x64 AppImage | Native and installed smoke passed under Xvfb | Same desktop run, artifact `nib-desktop-Linux-X64` (`NiB Desktop-0.1.0.AppImage`, 132,134,320 bytes) |

The installed-app smoke starts each packaged artifact with a missing configuration, supplies a valid configuration, selects **Check again**, opens all four workbench pages, and closes gracefully. A separate installed macOS arm64 run also completed a real Docker forecast from a synthetic 26-frame CMA window and opened its report in the same window. Run ID: `20261206T074315Z-e865497b1ddd0c4a`. This checks the workflow, not forecast skill.

These artifacts are unsigned test builds. CI targets each hosted runner's native CPU only: macOS arm64 and Windows/Linux x64. Real Docker forecast verification was performed on macOS arm64; Windows and Linux have installed startup/workbench smoke coverage but no real forecast run in this record.

## Verification record: 2026-12-11

Revision `f69b3d5f3dd0d39abf840f7a9cbe40bc4047d918` added the release workflow, first-run Doctor, local synthetic demo, and forecast CI.

| Check | Result | Evidence |
| --- | --- | --- |
| Local `scripts/run-tests.sh` | Passed | Ruff, Go vet/tests, 216 adapter/runtime tests, 658 verification tests, and 190 visualization tests passed; data-dependent tests skipped as reported by the runner. |
| Desktop unit tests | Passed | 7/7 tests, including synthetic CREF generation, authenticated APIs, writable demo paths, connection recovery, and packaged upgrade behavior. |
| Standard CI | Passed | [Run 48729245080](https://github.com/Nowcast-in-a-Box/Nowcast-in-a-box/actions/runs/48729245080) |
| Three-platform installed smoke | Passed | [Desktop run 48729245130](https://github.com/Nowcast-in-a-Box/Nowcast-in-a-box/actions/runs/48729245130) |
| Linux real Docker forecast/report | Passed | [Desktop run 48729380297](https://github.com/Nowcast-in-a-Box/Nowcast-in-a-box/actions/runs/48729380297), forecast run `20261211T063746Z-b961b4294a85bc18` reached `succeeded` and its report opened in the installed AppImage. |

The Linux forecast run built the diagnostics, CMA reader, and `pysteps_lk` images, prepared both resource groups, generated a 512x512 synthetic CREF mosaic covering the runtime 3 km regional grid, and completed the installed-app forecast/report flow without private sample data. The local packaged macOS arm64 run also passed this flow with forecast run `20261211T052038Z-56bdabd6408a9580`. These checks verify workflow integration, not forecast skill.

Windows CI verifies the normal per-user NSIS installation, startup/retry flow, local demo creation, four workbench pages, and graceful close. GitHub's hosted Windows runner uses Windows Server with Windows containers only, so it cannot run the Linux forecast images. This is a CI-runner limitation; NiB Desktop continues to target ordinary Windows user machines with Docker Desktop.
