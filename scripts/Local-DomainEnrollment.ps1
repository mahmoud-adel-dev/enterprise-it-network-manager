# Run locally by authorized IT only. Windows PowerShell 2.0+ syntax.
# Default is read-only. No remote execution, password storage, firewall change or restart.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$DomainFqdn,
    [string]$PilotOu,
    [switch]$Join,
    [switch]$AllowLegacyWindows7
)
$ErrorActionPreference = 'Stop'
if ($DomainFqdn -notmatch '^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$') { throw 'Use the exact AD DNS domain name.' }
$computer = Get-WmiObject -Class Win32_ComputerSystem
$os = Get-WmiObject -Class Win32_OperatingSystem
$sku = [int]$os.OperatingSystemSKU
$version = [version]$os.Version
$legacy = $version.Major -eq 6 -and $version.Minor -eq 1
$modern = $version.Major -eq 10
$editionOk = @(4,6,16,27,1,28,48,49,70,72,121,122,125,126,161,162,164,165) -contains $sku
$workstation = [int]$os.ProductType -eq 1
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
$elevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$dns = @(Get-WmiObject Win32_NetworkAdapterConfiguration -Filter 'IPEnabled=True' | ForEach-Object { $_.DNSServerSearchOrder } | Where-Object { $_ })
$dcFound = $false
if (Get-Command nltest.exe -ErrorAction SilentlyContinue) {
    & nltest.exe "/dsgetdc:$DomainFqdn" | Out-Host
    $dcFound = ($LASTEXITCODE -eq 0)
}
$secure = 'NOT_TESTED'
if ($computer.PartOfDomain -and $computer.Domain -ieq $DomainFqdn -and $elevated -and (Get-Command Test-ComputerSecureChannel -ErrorAction SilentlyContinue)) {
    try { if (Test-ComputerSecureChannel -ErrorAction Stop) { $secure = 'PASS' } else { $secure = 'FAIL' } } catch { $secure = 'UNKNOWN' }
}
$osOk = $workstation -and $editionOk -and ($modern -or ($legacy -and $AllowLegacyWindows7))
$report = New-Object PSObject -Property @{
    Hostname = $env:COMPUTERNAME; OS = $os.Caption; Version = $os.Version; SKU = $sku;
    LegacyWindows7 = $legacy; EditionEligible = $editionOk; Workstation = $workstation;
    CurrentDomainOrWorkgroup = $computer.Domain; PartOfDomain = $computer.PartOfDomain;
    TargetDomain = $DomainFqdn; DomainControllerDiscovered = $dcFound;
    DnsServers = ($dns -join ', '); Elevated = $elevated; SecureChannel = $secure;
    PreliminaryLocalChecks = ($osOk -and $dcFound -and $elevated -and -not $computer.PartOfDomain)
}
$report | Format-List | Out-Host
if (-not $Join) { Write-Host 'Read-only assessment complete. No configuration was changed.'; return }
if ($computer.PartOfDomain) { throw 'Already joined to a domain. This helper will not unjoin or migrate it.' }
if (-not $osOk -or -not $dcFound -or -not $elevated) { throw 'Local preflight failed. No changes made.' }
if ($legacy) { Write-Warning 'Windows 7 is unsupported; proceed only under a documented legacy exception. No .NET 8 Agent support.' }
if (-not $PilotOu -or $PilotOu -notmatch '^OU=.+,DC=') { throw 'Specify an approved pilot OU distinguished name.' }
$domainDn = (($DomainFqdn.Split('.') | ForEach-Object { 'DC=' + $_ }) -join ',')
if (-not $PilotOu.EndsWith(',' + $domainDn,[StringComparison]::OrdinalIgnoreCase)) { throw 'Pilot OU does not belong to target domain.' }
Write-Host 'Check the device owner, AD object/name conflict, DNS, clock, delegated join permissions, pilot GPOs, data backup and local recovery access before continuing.'
$ticket = Read-Host 'Approved change ticket (required)'
if ([string]::IsNullOrEmpty($ticket.Trim())) { throw 'Change ticket required.' }
$answer = Read-Host ('Confirm approval, backup and local recovery by typing this computer name: ' + $env:COMPUTERNAME)
if ($answer -cne $env:COMPUTERNAME) { throw 'Confirmation mismatch. No change made.' }
$credential = Get-Credential
if ($null -eq $credential) { throw 'No credential supplied.' }
try {
    Add-Computer -DomainName $DomainFqdn -OUPath $PilotOu -Credential $credential -ErrorAction Stop
    Write-Host 'Join command returned without an error. Restart locally during the approved window, then rerun the read-only assessment. This is NOT verified success.'
} finally { $credential = $null }
