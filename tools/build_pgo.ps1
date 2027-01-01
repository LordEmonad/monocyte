# Optional, workspace-local PGO build for measured block replay.
# This uses the public Monad RPC for a historical training block, outside timed benchmarks.
# Requires Blood 0.0.28 and matching LLVM llvm-profdata on PATH.
[CmdletBinding()]
param(
    [string]$Repo = (Split-Path -Parent $PSScriptRoot),
    [string]$Blood,
    [string]$Profdata = 'llvm-profdata'
)
$ErrorActionPreference = 'Stop'
if (-not $Blood) {
    $Blood = Join-Path (Split-Path -Parent $Repo) 'tools\blood-0.0.28\bin\blood.exe'
}
if (-not (Test-Path -LiteralPath $Blood)) { throw "Blood compiler unavailable at $Blood" }
$profdataExe = (Get-Command $Profdata -CommandType Application -ErrorAction Stop).Source
$out = Join-Path $env:TEMP ('monocyte-pgo-' + [guid]::NewGuid().ToString('N'))
if ($out.Contains(' ')) { throw "Blood needs an output path without spaces. Set TEMP to a no-space directory." }
$raw = Join-Path $out 'profiles'
New-Item -ItemType Directory -Path $raw -Force | Out-Null
$train = Join-Path $out 'training.exe'
$merged = Join-Path $out 'training.profdata'
$dest = Join-Path $out 'cyte-pgo.exe'
$oldProfile = $env:LLVM_PROFILE_FILE
Push-Location (Join-Path $Repo 'cli')
try {
    & $Blood build cyte.main --release --opt 3 --lto full "--pgo=generate=$raw" -o $train
    if ($LASTEXITCODE -ne 0) { throw "Training build failed" }
    $env:LLVM_PROFILE_FILE = Join-Path $raw 'cyte-%p.profraw'
    $real = & $train par 0x23fccbd --workers 4 --runs 7 --json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or !$real.ok -or !$real.serial_equivalent -or $real.tx_count -ne 53 -or $real.spec -ne 'monad-eight') {
        throw 'Historical replay training failed'
    }
    $synth = & $train par --synth 80 --workers 4 --runs 3 --synth-iters 20 --json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or !$synth.ok -or !$synth.scaling[0].serial_equivalent) {
        throw 'Synthetic training failed'
    }
    & $profdataExe merge -o $merged $raw
    if ($LASTEXITCODE -ne 0) { throw "Profile merge failed" }
    & $Blood build cyte.main --release --opt 3 --lto full "--pgo=use=$merged" -o $dest
    if ($LASTEXITCODE -ne 0) { throw "Profile-optimized build failed" }
    # Leave any installed or running cyte.exe alone.
    $buildDir = Join-Path (Split-Path -Parent $Repo) 'build'
    New-Item -ItemType Directory -Force -Path $buildDir | Out-Null
    $staged = Join-Path $buildDir 'cyte-pgo.exe'
    Copy-Item -LiteralPath $dest -Destination $staged -Force
    Get-Item -LiteralPath $staged
} finally {
    $env:LLVM_PROFILE_FILE = $oldProfile
    Pop-Location
}
