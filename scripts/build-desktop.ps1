$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$DesktopSrc = Join-Path $Root "desktop"
$BuildStage = Join-Path $Root "build\desktop-stage"
$RuntimeStage = Join-Path $Root "build\app-runtime"
$AgentExe = Join-Path $Root "release\EIT-Manager-Agent-Setup-x64.exe"
$PackagerOut = Join-Path $Root "build\desktop-packaged"

if (-not (Test-Path (Join-Path $RuntimeStage "node\node.exe"))) {
    throw "Bundled runtime missing; run scripts\prepare-runtime.ps1 first."
}
if (-not (Test-Path $AgentExe)) {
    throw "Offline Agent installer missing; run scripts\build-agent.ps1 first."
}

Write-Host "[build-desktop] Preparing Electron app source staging..."
if (Test-Path $BuildStage) { & node -e "require('node:fs').rmSync(require('node:path').toNamespacedPath(process.argv[1]), { recursive: true, force: true })" $BuildStage }
New-Item -ItemType Directory -Force -Path $BuildStage | Out-Null
Copy-Item -Path (Join-Path $DesktopSrc "*") -Destination $BuildStage -Recurse -Force

Write-Host "[build-desktop] Packaging Electron x64 executable with @electron/packager..."
if (Test-Path $PackagerOut) { & node -e "require('node:fs').rmSync(require('node:path').toNamespacedPath(process.argv[1]), { recursive: true, force: true })" $PackagerOut }

Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$PackScript = @'
const packager = require('@electron/packager');
const path = require('node:path');
(async () => {
  const root = process.argv[1];
  const appPaths = await packager({
    dir: path.join(root, 'build', 'desktop-stage'),
    name: 'Enterprise IT Network Manager',
    platform: 'win32',
    arch: 'x64',
    out: path.join(root, 'build', 'desktop-packaged'),
    overwrite: true,
    asar: false,
    prune: true,
    icon: path.join(root, 'desktop', 'assets', 'app.ico'),
    appVersion: '2.0.1',
    buildVersion: '20261231.1',
    appCopyright: 'Copyright (c) 2026 Enterprise IT Network Manager',
    win32metadata: {
      CompanyName: 'Enterprise IT Network Manager',
      FileDescription: 'Enterprise IT Network Manager Desktop Console',
      OriginalFilename: 'Enterprise IT Network Manager.exe',
      ProductName: 'Enterprise IT Network Manager',
      InternalName: 'EITManager',
    },
    extraResource: [
      path.join(root, 'build', 'app-runtime'),
    ],
  });
  console.log('PACKAGED_DIR=' + appPaths[0]);
})().catch((err) => { console.error(err); process.exit(1); });
'@

& node -e $PackScript $Root
if ($LASTEXITCODE -ne 0) { throw "Electron packager failed with code $LASTEXITCODE" }

$AppDist = Join-Path $PackagerOut "Enterprise IT Network Manager-win32-x64"
$ResourcesDir = Join-Path $AppDist "resources"
# Packager puts basename of extraResource -> resources\app-runtime; rename cleanly to resources\runtime
$AppRuntimeSrc = Join-Path $ResourcesDir "app-runtime"
$AppRuntimeDest = Join-Path $ResourcesDir "runtime"
if (Test-Path $AppRuntimeSrc) {
    if (Test-Path $AppRuntimeDest) {
        & node -e "require('node:fs').rmSync(require('node:path').toNamespacedPath(process.argv[1]), { recursive: true, force: true })" $AppRuntimeDest
    }
    $renamed = $false
    for ($try = 1; $try -le 10; $try++) {
        try {
            Start-Sleep -Milliseconds 500
            Rename-Item -Path $AppRuntimeSrc -NewName "runtime" -ErrorAction Stop
            $renamed = $true
            break
        } catch {
            if ($try -eq 10) { throw }
        }
    }
}

$AgentDestDir = Join-Path $ResourcesDir "agent"
New-Item -ItemType Directory -Force -Path $AgentDestDir | Out-Null
Copy-Item -Path $AgentExe -Destination (Join-Path $AgentDestDir "EIT-Manager-Agent-Setup-x64.exe") -Force
Copy-Item -Path (Join-Path $Root "WINDOWS_COMPATIBILITY_MATRIX.md") -Destination (Join-Path $AgentDestDir "WINDOWS_COMPATIBILITY_MATRIX.md") -Force

Write-Host "[build-desktop] Packaged Electron desktop directory ready at $AppDist"
