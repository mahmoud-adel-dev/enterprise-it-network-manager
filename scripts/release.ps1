$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location $Root
try {
    Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

    Write-Host "=== STEP 1/6: Typecheck & Regression Tests ==="
    & pnpm run typecheck
    if ($LASTEXITCODE -ne 0) { throw "typecheck failed" }
    & pnpm run test:pilot
    if ($LASTEXITCODE -ne 0) { throw "test:pilot failed" }
    & pnpm run test:discovery
    if ($LASTEXITCODE -ne 0) { throw "test:discovery failed" }
    & pnpm run test:switch-service
    if ($LASTEXITCODE -ne 0) { throw "test:switch-service failed" }
    & .\node_modules\.bin\tsx.cmd --test tests\*.test.cjs
    if ($LASTEXITCODE -ne 0) { throw "Phase 2/3 test suite failed" }

    Write-Host "=== STEP 2/6: Prepare Next.js Standalone, Node Runtime, Native SQLite & Service Host ==="
    & (Join-Path $PSScriptRoot "prepare-runtime.ps1")

    Write-Host "=== STEP 3/6: Build & Package Self-Contained C# Windows Agent Installer ==="
    & (Join-Path $PSScriptRoot "build-agent.ps1")

    Write-Host "=== STEP 4/6: Package Electron Desktop Console ==="
    & (Join-Path $PSScriptRoot "build-desktop.ps1")

    Write-Host "=== STEP 5/6: Compile Offline Windows Installer (Enterprise-IT-Network-Manager-Setup-x64.exe) ==="
    & (Join-Path $PSScriptRoot "build-installer.ps1")

    Write-Host "=== STEP 6/6: Verify Offline Package & Export Source Archive + SHA256SUMS ==="
    & (Join-Path $PSScriptRoot "verify-offline-package.ps1")

    $ReleaseDir = Join-Path $Root "release"
    $SourceZip = Join-Path $ReleaseDir "Enterprise-IT-Network-Manager-Source.zip"
    if (Test-Path $SourceZip) { Remove-Item $SourceZip -Force }

    # Clean source export excluding node_modules, .next, build, release, data, and secrets (.env.local)
    $ZipTmp = Join-Path $Root "build\src-export-stage"
    if (Test-Path $ZipTmp) { Remove-Item $ZipTmp -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $ZipTmp | Out-Null
    $RobocopyExit = (Start-Process -FilePath "robocopy.exe" -ArgumentList @(
        $Root, $ZipTmp, "/E",
        "/XD", "node_modules", ".next", "build", "release", "data", "bin", "obj", ".git",
        "/XF", ".env.local", "*.sqlite", "*.sqlite-wal", "*.sqlite-shm", "*.tsbuildinfo", "*.rar"
    ) -Wait -PassThru -NoNewWindow).ExitCode
    if ($RobocopyExit -ge 8) { throw "Robocopy source archive stage failed ($RobocopyExit)" }
    Compress-Archive -Path (Join-Path $ZipTmp "*") -DestinationPath $SourceZip -CompressionLevel Optimal
    Remove-Item $ZipTmp -Recurse -Force

    # Generate SHA256SUMS.txt across release binaries & deliverables
    $SumsFile = Join-Path $ReleaseDir "SHA256SUMS.txt"
    $SumLines = Get-ChildItem -Path $ReleaseDir -File | Where-Object { $_.Name -ne "SHA256SUMS.txt" } | Sort-Object Name | ForEach-Object {
        $h = (Get-FileHash -Path $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        "$h  $($_.Name)"
    }
    Set-Content -Path $SumsFile -Value ($SumLines -join "`r`n") -Encoding UTF8

    Write-Host "=== RELEASE PIPELINE COMPLETE ==="
    Get-ChildItem $ReleaseDir | Select-Object Name,Length | Format-Table -AutoSize
} finally {
    Pop-Location
}
