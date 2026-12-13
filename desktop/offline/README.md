# NiB Desktop 2.0 Alpha 1 • Offline CMA test kit

For internal testing on Apple Silicon Macs. Local ad hoc signature, no notarization. Verify the outer checksum received from the sender before opening. Use only a trusted copy. Do not redistribute data, images or weights without checking permissions.

## Set up

1. Install and start Docker Desktop with Compose v2 and Linux amd64 emulation available. Use a clean local Docker context. Allow Docker access to the extracted folder and your user Library. Keep ports 8765–8767 free. Quit other NiB launchers.
2. Extract the entire ZIP into a permanent writable folder under your home folder. Keep at least 15 GB free for extraction, Docker and test runs. Leave the sample files unchanged.
3. Double-click Install.command. It verifies the kit, loads the saved images and restores the IRENE cache if absent. No administrator password is needed by these scripts. If macOS blocks a trusted file, review Privacy & Security according to local policy. Do not disable system security.
4. Run Check-Environment.command. It checks files, code signature, Docker, Compose, image IDs, amd64 execution and the weight cache. It does not import images or start a forecast.
5. Open NiB Desktop.app. In Data Sources select CMA Radar and choose Sample-Data/CMA-Radar/20260701/CREF. Scan the folder and confirm 1 July 2026 UTC. Save the settings if prompted.
6. In Workflows use Import to open Workflows/pysteps.yaml. If asked for YAML text, paste the file contents. Validate and review the workflow, then start it. Follow the job in Runs. Check Visualization and Verification for the same issue time.
7. Repeat with nowcastnet.yaml and multi-model.yaml. All use the 18:00 UTC input window start, not the forecast issue time. The multi-model workflow requests all three products and MAE. Compare overlapping lead times only. IRENE CMA uses a rain-rate proxy and amd64 emulation. It is experimental and may take longer.

## Scope

240 local CMA CREF files at six-minute intervals. No DPC samples, other Hub models, Docker Desktop installer, personal settings, triggers or prior runs. New results stay in ~/Library/Application Support/nib-desktop/runs. Use a fresh macOS account if you have existing automation. Installation leaves conflicting tags and existing weight files intact. If checks fail, use a clean test profile and Docker environment.

The first eight images share Docker/images.tar.gz. Docker/irene.tar.gz holds the upstream amd64 image. Docker/images.txt records each tag, configuration ID and architecture. The offline build resolves IRENE by immutable Docker image ID instead of the upstream registry digest because docker save/load may lose registry references. The Handler recognizes this ID as linux/amd64 and disables automatic reader builds. Original reference
ghcr.io/sinapse-inpe/irene-nowcast@sha256:b4f89946c9951a2895092c43588bce70c53708ef064fbb4a71b4d22872b13d03
The original pinned SHA-256 for irene.pt is enforced. Models/irene.tar.gz contains the manifest and checkpoint for irene-nib-test-artifacts. No Hub download is required for these three workflows.
