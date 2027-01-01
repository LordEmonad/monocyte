# Monocyte Dashboard - refresh the frozen CLI snapshot, embedded wasm and saved fixtures.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File dashboard\refresh.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File dashboard\refresh.ps1 -SkipFixtures
#   powershell -NoProfile -ExecutionPolicy Bypass -File dashboard\refresh.ps1 -Cyte <path\to\cyte.exe> -Wasm <path\to\monocyte.wasm>
#
# Default: re-embeds build\monocyte.wasm into dashboard\wasm_embed.js (verifies 0 imports +
# monad_simulate_json, syncs receipts.json wasm facts), regenerates data\{block-demo,trace-*,
# pages-*}.json with the real cyte.exe over live Monad RPC, and copies build\cyte.exe to
# dashboard\vendor\cyte.exe as the frozen fallback. Run this after the final binary rebuild.

param(
  [switch]$SkipFixtures,
  [switch]$SkipWasm,
  [string]$Cyte = "",
  [string]$Wasm = ""
)

$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path      # ...\monocyte\dashboard
$repo = Split-Path -Parent $here                             # ...\monocyte
$build = Join-Path (Split-Path -Parent $repo) "build"        # ...\blood monad\build

$nodeArgs = @((Join-Path $here "build_assets.mjs"))
if ($Cyte -ne "") { $nodeArgs += @("--cyte", $Cyte) }
if ($Wasm -ne "") { $nodeArgs += @("--wasm", $Wasm) }
if ($SkipFixtures -and $SkipWasm) {
  Write-Host "refresh: nothing to do (-SkipFixtures -SkipWasm)"
  exit 0
} elseif ($SkipFixtures) {
  # wasm embed only
} elseif ($SkipWasm) {
  $nodeArgs += "--only-fixtures"
} else {
  $nodeArgs += "--fixtures"
}

Write-Host "refresh: node $($nodeArgs -join ' ')"
& node @nodeArgs
if ($LASTEXITCODE -ne 0) {
  Write-Error "refresh: build_assets.mjs failed with exit code $LASTEXITCODE"
  exit $LASTEXITCODE
}

if ($SkipFixtures) {
  $exe = if ($Cyte -ne "") { $Cyte } else { Join-Path $build "cyte.exe" }
  if (Test-Path $exe) {
    Copy-Item $exe (Join-Path $here "vendor\cyte.exe") -Force
    Write-Host "refresh: vendored dashboard\vendor\cyte.exe from $exe"
  } else {
    Write-Host "refresh: no live cyte.exe at $exe - keeping dashboard\vendor\cyte.exe"
  }
}

Write-Host ""
Write-Host "refresh: verifying embedded wasm + logic..."
& node (Join-Path $here "test_wasm.mjs")
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& node (Join-Path $here "test_logic.mjs")
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host ""
Write-Host "refresh: done. Hard-refresh the browser (the server reads files on every request, no restart needed)."
