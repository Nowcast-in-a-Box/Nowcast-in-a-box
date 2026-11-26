# NiB Desktop v0.0.13 prototype

This is a small Electron window around the existing Go Handler's local Console. It uses the same order editor, Docker checks, forecast jobs, history, and results. The Handler and Docker model containers remain separate processes.

## Run from source

Install Node.js, npm, Go 1.22 or newer, and Docker. Initialize the repository's pinned Atlas submodule before building.

```sh
git submodule update --init --recursive
cd desktop
npm ci
npm run dev
```

The desktop preparation step builds the Go Handler for the current computer and copies the existing runtime resources into `desktop/build/`. Opening the app starts the Handler when needed and loads its local Console. Docker is only needed for reader inspection, inference, and diagnostics; the Console remains usable for editing and history when Docker is unavailable.

In **Settings → Dataset folders**, use **Choose folder…** and then **Save folder**. The native dialog appears only inside NiB Desktop. The browser Console still accepts a path directly.

## Package locally

Run `npm run pack` from `desktop/` for an unpacked app in `desktop/dist/`, or `npm run dist` for the current platform's installer/archive. Build on macOS, Windows, and Linux separately. These commands do not publish a release. On macOS, set `CSC_IDENTITY_AUTO_DISCOVERY=false` for an unsigned prototype build. Signing, notarization, installer acceptance, and native testing on Windows/Linux are still required before distribution.

The app stores `config.yaml`, `nib-settings.json`, `orders/`, `runs/`, and `artifacts/` in Electron's per-user application data folder. It keeps the selected data folders in their original location. The packaged Handler and resources remain read-only inside the application. Closing the window leaves the Handler running so scheduled tasks and active runs continue. Use **Settings → Handler → Stop Handler** when you want to stop it; the Handler refuses to stop while a job is active.

This prototype uses the Handler's default local ports, 8765–8767. If a different NiB installation already owns the Handler session or these ports, the app shows a conflict instead of replacing it. Stop that installation with its own launcher before opening NiB Desktop. The prototype does not install Docker, download model images on launch, or update itself.
