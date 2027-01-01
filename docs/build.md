# Build and test

[Quickstart](../README.md#run-it-locally) · [CLI](reference.md) · [Results](verification.md)

## Mac with Apple silicon

Use macOS 15 or later and Apple’s Command Line Tools with Swift 6. If needed, run `xcode-select --install` and finish the Apple installer first. From a fresh clone, double-click **Install Monocyte.command** or run the following from the repository root.

```sh
./Install\ Monocyte.command
```

The first install places a locally signed app at `~/Applications/Monocyte.app` and opens it. An existing installation is left untouched. The app contains the native Blood engine, dashboard, examples, fonts and offline Wasm module. It runs without a checkout, Node.js or an installed compiler. Live data needs an internet connection. The app is built locally and has no Developer ID notarization. Intel Macs can use the [offline browser lab](../demo/index.html).

The build script uses Blood 0.0.28 when available. Otherwise it checks the SHA-256 of the pinned Apple silicon archive before using it in a temporary folder. Blood resolves public libraries using `package.lock`. The script checks that the lockfile stayed unchanged, verifies the signature and runs both gas examples.

### Build and test without installing

Choose a fresh directory ending in `.noindex` for each build. The default is `build.noindex`. To update, quit the installed app, move the previous bundle to a separate backup folder ending in `.noindex` and move the verified new app to `~/Applications`.

```sh
tools/build_macos.sh
app="$PWD/build.noindex/Monocyte.app"
export MONOCYTE_CYTE="$app/Contents/Helpers/cyte"
"$MONOCYTE_CYTE" verify-vectors vectors
node tools/test_macos.mjs "$MONOCYTE_CYTE"
node dashboard/test_server.mjs --offline
node dashboard/test_e2e.mjs --offline
open "$app"
```

The test scripts use Node.js 22 and Chrome. The Mac test exercises single and batched requests against a loopback server with saved responses. In the app, confirm that the block height advances, **⌘K** opens search, the Lab runs the storage example and **Bloodwork → Export report** opens a save dialog. Close the window and check that the server and feed exit. The app uses port 8756 when available and picks another local port if needed. **File → Open in Browser** opens the active server.

## Windows x64

The commands below run from the root of a fresh checkout in PowerShell on Windows x64. They use **[Blood 0.0.28](https://github.com/anomalyco/blood)**, Git, LLVM with `wasm-ld.exe` and Node.js 22. The dashboard server and offline scripts require no npm packages. The browser tests use Edge or Chrome.

Put `blood.exe` and LLVM on `PATH`. Use a checkout on NTFS with no spaces in the path. This version of Blood can fail to lint or link on other paths. The first build needs network access to resolve the public dependencies in [package.lock](../package.lock).

## CLI and native tests

```powershell
blood --version
blood check --all-errors
blood lint
blood test --release --engine native

New-Item -ItemType Directory -Path build -Force | Out-Null
Push-Location cli
try {
    blood build cyte.main --release --opt z --lto full -o ..\build\cyte.exe
    if ($LASTEXITCODE) { throw 'CLI build failed' }
} finally {
    Pop-Location
}

.\build\cyte.exe verify-vectors vectors
.\build\cyte.exe run 600054 --spec monad
.\build\cyte.exe run 600054 --spec cancun
```

The release-mode native test runner avoids the development engine's smaller stack. The two smoke tests should print `STATUS SUCCESS` with 8,103 and 2,103 gas, respectively.

To launch the dashboard using this exact build, run the following command. The launcher can otherwise select a sibling `..\build` binary or the bundled fallback.

```powershell
.\build\cyte.exe serve --live --dir dashboard
```

## Wasm

```powershell
New-Item -ItemType Directory -Path build -Force | Out-Null
$env:BLOOD_WASM_LD = (Get-Command wasm-ld.exe).Source
blood build monocyte_wasm --target wasm32-unknown-unknown --emit cdylib --opt z --lto full -o build\monocyte.wasm
if ($LASTEXITCODE) { throw 'Wasm build failed' }
Get-FileHash build\monocyte.wasm -Algorithm SHA256
```

Compare the result with [the shipped module](verification.md#bundled-artifacts). To refresh the embedded copies intentionally, run the commands below. The dashboard builder also synchronizes Wasm metadata in `receipts.json` and can refresh the vendored CLI when regenerating fixtures from a sibling build. Review the diff before committing.

```powershell
node demo/build_demo.mjs build/monocyte.wasm
node dashboard/build_assets.mjs --wasm build/monocyte.wasm --cyte dashboard/vendor/cyte.exe
```

## Offline checks

Run these independently of any public RPC. Use Node.js 22 for the headless browser runner.

```powershell
node tools/check_release.mjs
node demo/test_wasm.mjs
node dashboard/test_wasm.mjs
node dashboard/test_logic.mjs
node dashboard/test_server.mjs --offline
node dashboard/test_e2e.mjs --offline
```

The server and browser suites start their own loopback servers on free ports. Omitting `--offline` adds live checks and makes the result dependent on RPC availability.

## Profile-guided build

The Windows CLI in `dashboard/vendor/` uses profile-guided optimization. The size-optimized build above will have a different hash. For the profile-guided path, install a matching `llvm-profdata` on `PATH`, then run the following from an isolated checkout. The script trains on one historical block and synthetic transactions. The training step needs a public RPC.

```powershell
.\tools\build_pgo.ps1 -Blood (Get-Command blood.exe).Source
```

This writes `..\build\cyte-pgo.exe` in the **parent** of the checkout, leaving the vendored executable in place. Use a disposable parent folder if you already have a build there. See [replay benchmarking](verification.md#parallel-replay) for timing and equivalence checks.
