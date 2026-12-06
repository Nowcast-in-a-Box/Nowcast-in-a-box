# NiB Desktop handoff

Open the application to see the local startup panel. **Handler** shows whether Desktop can reach the Go service. **Docker** shows whether that service can reach its configured Docker daemon. Start Docker Desktop on macOS or Windows, or the Docker service on Linux, then select **Check again**. Use **Open workbench** to configure pipelines while Docker is offline. **Workbench → Startup status** returns to the checks.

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

The workflow also exercises a real desktop window with a temporary profile and an isolated offline Docker context. It starts with a missing configuration, supplies a valid one, clicks **Check again**, opens each workbench page, then closes the window and checks that all owned listener ports were released. To repeat the checkout smoke after building the native Handler, run `node desktop/test/smoke.cjs` (on headless Linux, use `xvfb-run -a`). The same flow runs against the packaged artifact with `node desktop/test/installed-smoke.cjs <app-executable> <resources-directory>`. Set `NIB_TEST_DATA_ROOT` to an absolute local dataset root to extend that installed-app test through a real Docker forecast and same-window report. This optional mode copies one local CMA `.bin` sample into a synthetic 26-frame window; it verifies the workflow, not forecast skill. The default test does not run a forecast.

The workflow uploads test artifacts, not signed public releases. It targets each hosted runner's own CPU architecture. Use a native machine for each architecture you intend to distribute and complete the installed-app checks below before declaring it supported.

For handoff, record the revision, OS, CPU, installer filename and observed result for each check below.

1. Open the installed application with Docker stopped. Verify the startup window reports Handler connected, shows Docker guidance, and opens the four workbench pages.
2. Start Docker and choose **Check again**. Open Pipelines, configure a pipeline, and verify its saved settings in Execution. Run it against a configured local dataset. Open the run's report in Visualization.
3. Quit and reopen. Verify the saved pipeline and run are still visible. Repeat with an already-running Handler and confirm it remains reachable after the window closes.
4. Use a separate test config with a port occupied by a different service. Verify the startup window stays visible and explains which address failed. Free the test port and choose **Check again**.
5. Run `npm --prefix desktop test`, `go vet ./...` and `go test ./...` after changing the startup protocol. Record platform launches independently of automated test results.
