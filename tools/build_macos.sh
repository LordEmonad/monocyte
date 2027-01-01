#!/bin/bash
# Build an independent, locally signed Monocyte.app on Apple silicon.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
if [[ "$(uname -sm)" != "Darwin arm64" || "$(sw_vers -productVersion | cut -d. -f1)" -lt 15 ]]; then
    echo "Monocyte needs macOS 15 or newer on Apple silicon." >&2
    exit 1
fi
if ! xcrun --find swiftc >/dev/null || ! xcrun --find git >/dev/null; then
    echo "Install Apple's Command Line Tools with xcode-select --install and try again." >&2
    exit 1
fi

# Use a space-free link path for Blood. Keep builds out of Spotlight
# even when the source folder or the final app path contains spaces.
out=${1:-"$root/build.noindex"}
mkdir -p "$out"
out=$(cd "$out" && pwd -P)
app="$out/Monocyte.app"
if [[ "$out" != *.noindex || -e "$app" || -L "$app" ]]; then
    echo "Choose a .noindex output directory without an existing Monocyte.app." >&2
    exit 1
fi
work=$(mktemp -d /private/tmp/monocyte.XXXXXXXX)
trap 'rm -r -- "$work"' EXIT
workdir="$work/build.noindex"
mkdir -p "$workdir/source/cli" "$workdir/source/wasm"
source_dir="$workdir/source"
cp ./*.blood package.lock blood-lint.json "$source_dir/"
cp cli/*.blood "$source_dir/cli/"
cp wasm/*.blood "$source_dir/wasm/"

# Prefer a matching toolchain. Otherwise verify a temporary pinned archive.
compiler=${BLOOD_BIN:-blood}
if ! "$compiler" --version 2>/dev/null | grep -q '^blood 0\.0\.28 '; then
    archive=blood-0.0.28-macos-arm64.tar.gz
    sha=67037f4b13d6e8eacfd9f320dac2a02f9f6fe393263bed06d02ba281db2d9ee1
    echo "Downloading Blood 0.0.28 for this build..."
    (
        cd "$workdir"
        /usr/bin/curl -q -fLsS --retry 3 --proto '=https' "https://github.com/anomalyco/blood/releases/download/v0.0.28/$archive" -o "$archive"
        echo "$sha  $archive" | shasum -a 256 -c -
        mkdir compiler
        tar -xzf "$archive" -C compiler
    )
    compiler="$workdir/compiler/blood"
    export BLOOD_STD_STORE="$workdir/compiler/std-store"
fi
export BLOOD_BIN="$compiler"
echo "Building the native execution engine..."
(
    cd "$source_dir/cli"
    "$compiler" build cyte.main --release --opt z --lto full -o "$workdir/cyte"
)
cmp package.lock "$source_dir/package.lock"
bundle="$workdir/Monocyte.app"
contents="$bundle/Contents"
res="$contents/Resources"
dash="$res/dashboard"
mkdir -p "$contents/MacOS" "$contents/Helpers" "$dash/fonts" "$dash/data" "$workdir/Monocyte.iconset"
cp macos/Info.plist "$contents/"
cp "$workdir/cyte" "$contents/Helpers/cyte"
cp LICENSE-APACHE LICENSE-MIT "$res/"
cp dashboard/{index.html,*.js,*.css,*.svg} "$dash/"
cp dashboard/data/{block-*,pages-*,trace-*,bloodwork-samples,live-demo,receipts}.json "$dash/data/"
cp dashboard/fonts/{geist.woff2,geist-license.txt} "$dash/fonts/"

echo "Building the dashboard window and icon..."
sdk=$(xcrun --show-sdk-path)
xcrun swiftc -sdk "$sdk" -swift-version 6 -target arm64-apple-macos15.0 -O \
    macos/Engine.swift macos/main.swift -o "$contents/MacOS/Monocyte"
xcrun swift -sdk "$sdk" macos/Icon.swift docs/screens/monocyte.svg "$workdir/Monocyte.iconset"
iconutil -c icns "$workdir/Monocyte.iconset" -o "$res/Monocyte.icns"
codesign --force --sign - --identifier org.emonad.Monocyte.cyte "$contents/Helpers/cyte"
codesign --force --sign - "$bundle"
codesign --verify --deep --strict "$bundle"
plutil -lint "$contents/Info.plist"
"$contents/Helpers/cyte" version | grep -F "cyte $(plutil -extract CFBundleShortVersionString raw "$contents/Info.plist") "
"$contents/Helpers/cyte" run 600054 --spec monad | grep 'STATUS SUCCESS .*gas_used=8103 '
"$contents/Helpers/cyte" run 600054 --spec cancun | grep 'STATUS SUCCESS .*gas_used=2103 '
mv "$bundle" "$app"
echo "Built $app"
