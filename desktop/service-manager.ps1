param(
    [Parameter(Mandatory=$true)]
    [ValidateSet("install", "uninstall", "start", "stop", "status")]
    [string]$Action,
    [string]$InstallDir = (Split-Path -Parent $PSScriptRoot),
    [string]$DataDir = (Join-Path $env:ProgramData "EnterpriseITNetworkManager")
)

$ErrorActionPreference = "Stop"
$ServiceName = "EnterpriseITNetworkManagerService"
$DisplayName = "Enterprise IT Network Manager Server & Worker"
$ServiceExe = Join-Path $InstallDir "runtime\service\EITServiceHost.exe"

if (-not (Test-Path $ServiceExe)) {
    $AltExe = Join-Path $PSScriptRoot "..\build\app-runtime\service\EITServiceHost.exe"
    if (Test-Path $AltExe) { $ServiceExe = (Resolve-Path $AltExe).Path }
}

function Set-DataDirectoryPermissions {
    param([string]$TargetDataDir)
    $SubDirs = @("database", "config", "logs", "backups", "packages", "certificates", "runtime", "temp")
    foreach ($sub in $SubDirs) {
        New-Item -ItemType Directory -Force -Path (Join-Path $TargetDataDir $sub) | Out-Null
    }
    try {
        # Grant NetworkService and Administrators modify rights cleanly on persistent data dir only
        $acl = Get-Acl $TargetDataDir
        $ruleNs = New-Object System.Security.AccessControl.FileSystemAccessRule(
            "NT AUTHORITY\NETWORK SERVICE", "Modify", "ContainerInherit,ObjectInherit", "None", "Allow"
        )
        $acl.SetAccessRule($ruleNs)
        Set-Acl -Path $TargetDataDir -AclObject $acl
        & icacls.exe $TargetDataDir /grant "NT AUTHORITY\NETWORK SERVICE:(OI)(CI)M" /T /C /Q | Out-Null
    } catch {
        Write-Warning "Failed to update NetworkService ACL on $TargetDataDir : $_"
    }
}

switch ($Action) {
    "install" {
        if (-not (Test-Path $ServiceExe)) { throw "Service executable not found: $ServiceExe" }
        Set-DataDirectoryPermissions -TargetDataDir $DataDir
        [Environment]::SetEnvironmentVariable("EIT_DATA_DIR", $DataDir, "Machine")

        $existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        if ($existing) {
            if ($existing.Status -ne "Stopped") {
                Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
                Start-Sleep -Seconds 2
            }
            sc.exe config $ServiceName binPath= "`"$ServiceExe`"" obj= "NT AUTHORITY\NetworkService" start= delayed-auto displayname= "`"$DisplayName`"" | Out-Null
        } else {
            sc.exe create $ServiceName binPath= "`"$ServiceExe`"" obj= "NT AUTHORITY\NetworkService" start= delayed-auto displayname= "`"$DisplayName`"" | Out-Null
        }
        sc.exe description $ServiceName "Enterprise IT Network Manager standalone local API server and background maintenance worker." | Out-Null
        # Bounded Windows SCM recovery policy: restart after 5s, 15s, 60s; reset counter daily
        sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/15000/restart/60000 | Out-Null
        Start-Service -Name $ServiceName
        Write-Output "INSTALLED_AND_STARTED"
    }
    "uninstall" {
        $existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        if ($existing) {
            if ($existing.Status -ne "Stopped") {
                Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
                Start-Sleep -Seconds 2
            }
            sc.exe delete $ServiceName | Out-Null
        }
        Write-Output "UNINSTALLED"
    }
    "start" {
        Start-Service -Name $ServiceName
        Write-Output "STARTED"
    }
    "stop" {
        Stop-Service -Name $ServiceName -Force
        Write-Output "STOPPED"
    }
    "status" {
        $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        if ($null -eq $svc) {
            Write-Output "NOT_INSTALLED"
        } else {
            Write-Output $svc.Status.ToString().ToUpperInvariant()
        }
    }
}
