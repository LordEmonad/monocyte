#!/bin/bash
# First install only. Leave any installed or running copy untouched.
set -euo pipefail
cd "$(dirname "$0")"
destination="$HOME/Applications/Monocyte.app"
if [[ -e "$destination" || -L "$destination" || -e /Applications/Monocyte.app ]]; then
    echo "Monocyte is already installed. Open it from Applications."
    echo "To build a separate copy for review, see docs/build.md."
    exit 0
fi
mkdir -p "$HOME/Applications"
stage=$(mktemp -d "$HOME/Applications/.monocyte.XXXXXXXX")
trap 'rmdir "$stage/build.noindex" "$stage" 2>/dev/null || true' EXIT
tools/build_macos.sh "$stage/build.noindex"
app="$stage/build.noindex/Monocyte.app"
codesign --verify --deep --strict "$app"
"$app/Contents/MacOS/Monocyte" --smoke
[[ ! -e "$destination" && ! -L "$destination" ]]
mv -n "$app" "$destination"
[[ ! -e "$app" ]]
echo "Installed $destination"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$destination"
open "$destination"
