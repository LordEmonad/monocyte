# Build and test

[Install on Mac or Windows](https://foundation.emonad.lol/monocyte/) for the ready-to-use app. The steps below are for maintainers.

## Package the desktop release

The [desktop workflow](../.github/workflows/desktop.yml) verifies the published v0.4.0 Apple silicon ZIP by SHA-256, checks its signature, creates a DMG and tests copies after eject. The Windows setup tool accepts the original v0.4.0 Windows ZIP and signed Microsoft VC145 x64 runtime 14.52.37029 by pinned SHA-256.

In an x64 Visual Studio developer shell with Blood 0.0.28, editbin and Inno Setup 6.7.3, run `blood build distribution.installer.main --release -o MonocytePackage.exe` from the repository root. Pass the resulting tool the full paths to ISCC.exe, Monocyte-Windows-x64.zip, vcruntime140.dll and an empty output folder, in that order. The dashboard uses the Windows GUI subsystem and cyte remains a console tool. Run the installer tests before publishing a new build.

The desktop and CLI use Blood 0.0.28. See the [dependency lock](../package.lock) and [two-platform build](../.github/workflows/offline.yml). Use a path without spaces for compiler outputs. Both desktop packages include the app, an independent CLI, the original artwork and saved data.

## Verify the same release on both machines

Start a separate branch per change from the same GitHub commit. Use a clean native checkout per machine and keep build outputs local. Before switching machines, push the branch and share the commit ID. Fast-forward a clean checkout on the second machine. Leave any uncommitted checkout alone.

Both jobs use [distribution.blood](../tools/distribution.blood) to stage the public examples and compare the packaged bytes, check both gas schedules, replay the vectors and exercise the desktop. The Windows and Mac jobs then reopen their own ZIP in a path containing spaces and run the extracted binaries. Manual runs produce both ZIPs as separate Actions artifacts. Publishing is a separate step.

From the repository root, use `blood run tools/distribution.blood -- verify <path>` on the host that built the package. Supply the extracted Windows folder or the Mac .app. Use a fresh staging directory for each build. Extra files under data fail verification. Use the matching source revision for a package. The published Windows 0.4.0 ZIP used CRLF for text resources. New builds use LF on both systems. Verify older ZIPs with the checksums on their release page.

## Mac with Apple silicon

On macOS 15 or later install Apple’s Command Line Tools. In a clone of this repository, double-click **Install Monocyte.command** for a first install. It leaves an existing copy alone. The build script stages sources outside Spotlight search and verifies the compiler archive, package lock, local code signature, app metadata, example gas costs and the desktop self-test. No Apple distribution certificate is included.

### Build and test without installing

```sh
tools/build_macos.sh
app="$PWD/build.noindex/Monocyte.app"
"$app/Contents/MacOS/Monocyte" --smoke
"$app/Contents/Helpers/cyte" verify-vectors vectors
open "$app" --args --offline
```

The output directory must end in `.noindex` and contain no existing Monocyte app. Supply an alternative output directory as the first argument to the build script.

## Windows x64

For the published ZIP, extract the full folder, then open Monocyte.exe. Keep the data directory and both executables together. Use Windows 10 or 11 x64 with Direct3D 12 support and the Visual C++ runtime.

To reproduce the build on GitHub, run **Actions → Offline checks → Run workflow**. The Windows job checks the Blood archive, builds the CLI and native UI, tests the packaged data, renders the views, exercises pointer and keyboard controls and uploads a ZIP. The workflow’s two Windows steps contain the complete PowerShell and Developer Command Prompt commands.

For a local build, use a path without spaces on NTFS with Visual Studio C++ Build Tools, the Windows SDK, LLVM and Git installed. Run those two steps with `GITHUB_WORKSPACE` set to the repository, `RUNNER_TEMP` set to a new scratch directory, and the compiler variables from the first step exported to the second step. The Windows build uses the toolkit workspace at the exact commit in the lockfile. The standalone dependency check in Blood 0.0.28 rejects inline assembly in Windows SDK headers. Only the temporary dependency manifest changes. Both platforms compile the same desktop modules.

## Offline checks

With Blood 0.0.28 installed, run from a space-free checkout.

```sh
blood check --all-errors
blood lint
blood test --release --engine native
```

There are 308 native tests. The separate CLI command `cyte verify-vectors vectors` runs 61 official Ethereum VM tests. Pass these arguments directly to the packaged desktop executable.

| Argument | What it checks |
| --- | --- |
| `--self-test` | Nine dual-spec simulations, seven saved reports, 14 fixtures and the USDC gas and receipt relationships |
| `--smoke` | Ten offscreen frames using the native window host, including mouse input and keyboard navigation |
| `--capture DIR` | Saves screenshots into an existing directory |
| `--offline` | Opens the recorded snapshot without starting the feed |
| `--check-live` | Opt-in online check of the live feed and a public transaction replay |

## Wasm

The library remains independently buildable. From the root, create a build directory and run the following command.

```sh
blood build monocyte_wasm --target wasm32-unknown-unknown --emit cdylib --opt z --lto full -o build/monocyte.wasm
```

See the [ABI and JSON schema](../demo/README.md). The desktop calls the same implementation inside its native process. The [0.3 archive](https://github.com/LordEmonad/monocyte/tree/ebef6cbb0cb815ce6323bfc2050c2f8d609218db) contains the former browser host, developer scripts and historical benchmark harness.
