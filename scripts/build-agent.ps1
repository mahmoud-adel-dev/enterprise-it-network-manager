$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$AgentSln = Join-Path $Root "agent\EndpointManagementAgent.sln"
$AgentProj = Join-Path $Root "agent\src\EndpointManagementAgent\EndpointManagementAgent.csproj"
$PublishDir = Join-Path $Root "build\agent-publish\win-x64"
$ReleaseDir = Join-Path $Root "release"
New-Item -ItemType Directory -Force -Path $PublishDir, $ReleaseDir | Out-Null

$env:NUGET_PACKAGES = "D:\nuget\packages"
$env:DOTNET_CLI_HOME = "D:\dotnet_home"
$env:TEMP = "D:\temp"
$env:TMP = "D:\temp"
New-Item -ItemType Directory -Force -Path $env:NUGET_PACKAGES, $env:DOTNET_CLI_HOME, $env:TEMP | Out-Null

Write-Host "[build-agent] Running C# unit tests (EndpointManagementAgent.Tests)..."
& "D:\dotnet\dotnet.exe" test $AgentSln -c Release
if ($LASTEXITCODE -ne 0) { throw "C# Agent tests failed with code $LASTEXITCODE" }

Write-Host "[build-agent] Publishing self-contained win-x64 EndpointManagementAgent.exe..."
if (Test-Path $PublishDir) { Remove-Item $PublishDir -Recurse -Force }
& "D:\dotnet\dotnet.exe" publish $AgentProj `
    -c Release `
    -r win-x64 `
    --self-contained true `
    -p:PublishSingleFile=true `
    -p:IncludeNativeLibrariesForSelfExtract=true `
    -o $PublishDir
if ($LASTEXITCODE -ne 0) { throw "Agent publish failed with code $LASTEXITCODE" }

$Iscc = Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe"
if (-not (Test-Path $Iscc)) { throw "Inno Setup 6 ISCC.exe not found at $Iscc" }

Write-Host "[build-agent] Compiling EIT-Manager-Agent-Setup-x64.exe via Inno Setup 6..."
& $Iscc (Join-Path $Root "installer\agent.iss")
if ($LASTEXITCODE -ne 0) { throw "Inno Setup Agent compilation failed with code $LASTEXITCODE" }

Write-Host "[build-agent] Produced: $(Join-Path $ReleaseDir 'EIT-Manager-Agent-Setup-x64.exe')"
