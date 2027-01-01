# Rebuilds monocyte.wasm, copies it to <workspace>\build\monocyte.wasm, regenerates
# demo\monocyte.wasm.js and runs the demo's Node test.
# Usage (from anywhere):  powershell -ExecutionPolicy Bypass -File tools\build_demo.ps1
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$blood = Join-Path (Split-Path -Parent $repo) 'tools\blood-0.0.28\bin\blood.exe'
if (-not (Test-Path $blood)) { throw "blood compiler not found at $blood" }
$env:BLOOD_WASM_LD = 'C:\Program Files\LLVM\bin\wasm-ld.exe'

# Build outputs must go to a path without spaces.
$tmpDir = Join-Path $env:TEMP 'monocyte-build'
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
$tmpWasm = Join-Path $tmpDir 'monocyte.wasm'

Push-Location $repo
try {
    & $blood build monocyte_wasm --target wasm32-unknown-unknown --emit cdylib --opt z --lto full -o $tmpWasm
    if ($LASTEXITCODE -ne 0) { throw "blood build failed ($LASTEXITCODE)" }

    $buildDir = Join-Path (Split-Path -Parent $repo) 'build'
    New-Item -ItemType Directory -Force -Path $buildDir | Out-Null
    $dest = Join-Path $buildDir 'monocyte.wasm'
    Copy-Item $tmpWasm $dest -Force
    Write-Host "copied   $dest"

    node demo/build_demo.mjs
    if ($LASTEXITCODE -ne 0) { throw "demo/build_demo.mjs failed ($LASTEXITCODE)" }

    node demo/test_wasm.mjs
    if ($LASTEXITCODE -ne 0) { throw "demo/test_wasm.mjs failed ($LASTEXITCODE)" }
} finally {
    Pop-Location
}
