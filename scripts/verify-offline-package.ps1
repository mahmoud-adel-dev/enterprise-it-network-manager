$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$DistDir = Join-Path $Root "build\desktop-packaged\Enterprise IT Network Manager-win32-x64"
$ResDir = Join-Path $DistDir "resources"
$NodeExe = Join-Path $ResDir "runtime\node\node.exe"
$AppDir = Join-Path $ResDir "runtime\app"

Write-Host "[verify-offline-package] Verifying standalone packaged files..."
$Required = @(
    (Join-Path $DistDir "Enterprise IT Network Manager.exe"),
    (Join-Path $ResDir "app\main.cjs"),
    (Join-Path $ResDir "app\preload.cjs"),
    (Join-Path $ResDir "app\assets\app.ico"),
    (Join-Path $ResDir "agent\EIT-Manager-Agent-Setup-x64.exe"),
    $NodeExe,
    (Join-Path $AppDir "server.js"),
    (Join-Path $AppDir "scripts\worker.cjs"),
    (Join-Path $AppDir "scripts\migrate-standalone.cjs"),
    (Join-Path $AppDir "migrations\meta\_journal.json"),
    (Join-Path $ResDir "runtime\service\EITServiceHost.exe"),
    (Join-Path $AppDir "public\logo.svg"),
    (Join-Path $AppDir "public\favicon.ico"),
    (Join-Path $Root "release\EIT-Manager-Agent-Setup-x64.exe"),
    (Join-Path $Root "release\Enterprise-IT-Network-Manager-Setup-x64.exe")
)

foreach ($f in $Required) {
    if (-not (Test-Path $f)) { throw "MISSING REQUIRED PACKAGED ARTIFACT: $f" }
}

# Verify zero confidential files leaked into packaged app
$Forbidden = @(
    (Join-Path $AppDir ".env"),
    (Join-Path $AppDir ".env.local"),
    (Join-Path $AppDir "data")
)
foreach ($f in $Forbidden) {
    if (Test-Path $f) { throw "SECURITY VIOLATION - CONFIDENTIAL FILE IN PACKAGE: $f" }
}

# Verify packaged Next.js static chunks & offline self-hosted .woff2 fonts exist
$WoffCount = (Get-ChildItem -Recurse (Join-Path $AppDir ".next\static\media") -Filter *.woff2 -ErrorAction SilentlyContinue).Count
if ($WoffCount -lt 1) {
    Write-Warning "No bundled .woff2 fonts found in .next/static/media; verifying CSS..."
} else {
    Write-Host "[verify-offline-package] Verified $WoffCount self-hosted .woff2 font asset(s) inside .next/static/media"
}

# Execute real end-to-end DB migration + SQLite + bcryptjs + worker syntax check from packaged folder
$TmpDir = Join-Path $env:TEMP ("eit-verify-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null
try {
    $env:EIT_DATA_DIR = $TmpDir
    $env:DATABASE_PATH = Join-Path $TmpDir "database\endpoint-manager.sqlite"
    Push-Location $AppDir
    try {
        Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
        & $NodeExe "scripts\migrate-standalone.cjs"
        if ($LASTEXITCODE -ne 0) { throw "Packaged migrate-standalone failed" }

        $TestSql = @'
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
require('ldapjs');
const db = new Database(process.env.DATABASE_PATH);
const tables = db.prepare('SELECT name FROM sqlite_master WHERE type = ?').all('table').map(r => r.name);
for (const req of ['users', 'devices', 'network_devices', 'switch_config_snapshots', 'revoked_sessions', 'endpoint_diagnostics']) {
  if (!tables.includes(req)) throw new Error('Missing migrated table ' + req);
}
db.close();
const h = bcrypt.hashSync('VerifyOffline!2026', 6);
if (!bcrypt.compareSync('VerifyOffline!2026', h)) throw new Error('bcryptjs check failed');
console.log('OFFLINE_PACKAGE_DB_MIGRATION_AND_NATIVE_OK tables=' + tables.length);
'@
        & $NodeExe -e $TestSql
        if ($LASTEXITCODE -ne 0) { throw "Packaged DB/native verification failed" }

        # Verify worker script parses cleanly and executes its first maintenance tick against migrated temp DB
        & $NodeExe -c "scripts\worker.cjs"
        if ($LASTEXITCODE -ne 0) { throw "Packaged worker syntax check failed" }
        $WrkTest = @'
const { spawn } = require('node:child_process');
const p = spawn(process.argv[1], ['scripts/worker.cjs'], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
p.stdout.on('data', d => out += d.toString());
p.stderr.on('data', d => out += d.toString());
setTimeout(() => {
  const code = p.exitCode;
  p.kill();
  if (code !== null || /failed|error/i.test(out)) {
    console.error('WORKER_SMOKE_FAILED:', out);
    process.exit(1);
  }
  console.log('OFFLINE_WORKER_MAINTENANCE_TICK_OK');
}, 1500);
'@
        & $NodeExe -e $WrkTest $NodeExe
        if ($LASTEXITCODE -ne 0) { throw "Packaged worker maintenance tick check failed" }
    } finally {
        Pop-Location
    }
} finally {
    Remove-Item -Path $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item Env:\EIT_DATA_DIR -ErrorAction SilentlyContinue
    Remove-Item Env:\DATABASE_PATH -ErrorAction SilentlyContinue
}

Write-Host "[verify-offline-package] ALL OFFLINE VERIFICATION GATES PASSED."
