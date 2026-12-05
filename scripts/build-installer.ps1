$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Iscc = Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe"
if (-not (Test-Path $Iscc)) { throw "Inno Setup 6 ISCC.exe not found at $Iscc" }

$AppDist = Join-Path $Root "build\desktop-packaged\Enterprise IT Network Manager-win32-x64"
if (-not (Test-Path (Join-Path $AppDist "Enterprise IT Network Manager.exe"))) {
    throw "Packaged desktop executable not found at $AppDist"
}

Write-Host "[build-installer] Compiling Enterprise-IT-Network-Manager-Setup-x64.exe..."
# Map a temporary short virtual drive so deep file paths stay well below Windows 260-char MAX_PATH during ISCC compression
$SubstDrive = $null
foreach ($letter in @('Z', 'Y', 'X', 'W', 'V', 'U', 'T', 'S', 'R')) {
    if (-not (Test-Path "${letter}:\")) {
        $SubstDrive = $letter
        break
    }
}
if (-not $SubstDrive) { throw "No free drive letter found for temporary subst mapping" }

& cmd.exe /c "subst ${SubstDrive}: `"$AppDist`""
if ($LASTEXITCODE -ne 0) { throw "Failed to map temporary subst drive ${SubstDrive}:" }
try {
    & $Iscc "/DSourceDistDir=${SubstDrive}:" (Join-Path $Root "installer\main.iss")
    if ($LASTEXITCODE -ne 0) { throw "Inno Setup main installer failed with code $LASTEXITCODE" }
} finally {
    & cmd.exe /c "subst ${SubstDrive}: /D" | Out-Null
}

$SetupExe = Join-Path $Root "release\Enterprise-IT-Network-Manager-Setup-x64.exe"
if (-not (Test-Path $SetupExe)) { throw "Missing final setup binary: $SetupExe" }
$SizeMb = [Math]::Round((Get-Item $SetupExe).Length / 1MB, 2)
Write-Host "[build-installer] Compiled $SetupExe ($SizeMb MB)"
