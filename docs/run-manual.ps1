# run-manual.ps1 - auto screenshots + operation manual (HTML + Markdown), EOS mechanism 5
# Not part of gradlew check (real ports required). Script: docs/manual/flows.mjs ; runner: docs/manual/build-manual.mjs
# Prereq: backend :8083 (.\gradlew.bat bootRun) + Vite :5173 (cd frontend; npm run dev)
# Output: docs/manual/<manual>.html, .md, shots/*.png  (served at /manual/ by Vite manualDocs plugin)
# Usage:
#   .\docs\run-manual.ps1             # headless
#   .\docs\run-manual.ps1 -Headed     # watch the browser
#   .\docs\run-manual.ps1 -Open       # open the HTML manual afterwards
#   .\docs\run-manual.ps1 -InstallDeps
param(
    [string]$BaseUrl = 'http://localhost:5173',
    [switch]$Headed,
    [switch]$Open,
    [switch]$InstallDeps
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
Set-Location $projectRoot
$uiSmokeDir = Join-Path $PSScriptRoot 'ui-smoke'
$manualDir = Join-Path $PSScriptRoot 'manual'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js required (node -v).' }

function Test-Up([string]$url) {
    try { return (Invoke-WebRequest -Uri $url -TimeoutSec 5 -UseBasicParsing).StatusCode -eq 200 } catch { return $false }
}

# Services that must be UP before screenshots (name = url)
$required = [ordered]@{
    'backend :8083 (bootRun)'  = 'http://localhost:8083/actuator/health'
    'frontend :5173 (Vite)'    = ('{0}/docs/glossary.html' -f $BaseUrl.TrimEnd('/'))
}
$down = @($required.Keys | Where-Object { -not (Test-Up $required[$_]) })
if ($down.Count) {
    throw "not UP: $($down -join ', ')  (start backend bootRun and: cd frontend; npm run dev)"
}

$localPuppeteer = Join-Path $uiSmokeDir 'node_modules\puppeteer'
if ($InstallDeps -or -not (Test-Path $localPuppeteer)) {
    if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw 'npm required.' }
    Write-Host 'Installing puppeteer in docs/ui-smoke (one-time)...' -ForegroundColor Yellow
    $prevNodeOpts = $env:NODE_OPTIONS
    if (-not $env:NODE_OPTIONS) { $env:NODE_OPTIONS = '--use-system-ca' }
    Push-Location $uiSmokeDir
    try {
        npm install --no-fund --no-audit
        if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }
    } finally {
        Pop-Location
        if ($null -eq $prevNodeOpts) { Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue } else { $env:NODE_OPTIONS = $prevNodeOpts }
    }
}

$mode = if ($Headed) { 'headed' } else { 'headless' }
Write-Host "Operation manual ($mode) -> $BaseUrl" -ForegroundColor Cyan
$nodeArgs = @((Join-Path $manualDir 'build-manual.mjs'), "--baseUrl=$BaseUrl")
if ($Headed) { $nodeArgs += '--headed' }
& node @nodeArgs
if ($LASTEXITCODE -ne 0) {
    Write-Host 'FAILED - see docs\manual\shots\_fail-*.png' -ForegroundColor Red
    exit $LASTEXITCODE
}

# PowerShell 5 reads BOM-less UTF-8 as ANSI: build the Chinese file name from code points instead of a literal
$manualName = [string]::new([char[]](0x64CD, 0x4F5C, 0x624B, 0x518A)) + '.html'
$html = Join-Path $manualDir $manualName
Write-Host ''
Write-Host "[OK] manual: $html" -ForegroundColor Green
if ($Open) { Start-Process $html }
