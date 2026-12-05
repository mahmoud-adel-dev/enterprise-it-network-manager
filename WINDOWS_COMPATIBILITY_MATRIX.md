# Enterprise IT Network Manager — Windows Compatibility Matrix

**Application Version:** 2.0.0 (`Build 20261205.3`)  
**Installer Packages:**
- `Enterprise-IT-Network-Manager-Setup-x64.exe` (Management Server / Desktop Console)
- `EIT-Manager-Agent-Setup-x64.exe` (Endpoint Agent Windows Service)

## 1. Management Server / Desktop Console (`Enterprise-IT-Network-Manager-Setup-x64.exe`)

| Operating System | Architecture | Support Status | Notes |
| --- | --- | --- | --- |
| Windows 11 Pro / Enterprise (22H2, 23H2, 24H2) | x64 | Supported (Targeted) | Electron 34.3.2 + Chromium + Node.js v24.19.0 + .NET 8 Self-Contained Service Host |
| Windows 10 Pro / Enterprise / LTSC (1809 / 21H2 / 22H2+) | x64 | Supported (Targeted) | Meets Inno Setup `MinVersion=10.0` and Electron/Node.js x64 baseline |
| Windows Server 2016 / 2019 / 2022 / 2025 | x64 | Supported (Server Service Mode) | `EnterpriseITNetworkManagerService` runs under `NT AUTHORITY\NetworkService` |
| Windows 7 / Windows 8.1 | x64 | Not Supported (Console) | Electron 34 and Node.js v24 require Windows 10+ / Server 2016+ kernel APIs |
| 32-bit (x86) Windows | x86 | Not Supported | `ArchitecturesAllowed=x64compatible` enforced by installer |

### Hardware & Prerequisite Notes (Offline Guaranteed)
- **Bundled Runtimes (No Internet Required):** Node.js `v24.19.0` (x64), native `better-sqlite3` (`win32-x64.node`), Chromium (via Electron `v34.3.2`), and `.NET 8` self-contained `EITServiceHost.exe`.
- **Disk Space:** Recommend >= 1 GB free for application binaries + persistent `%ProgramData%\EnterpriseITNetworkManager` (or `%LOCALAPPDATA%\EnterpriseITNetworkManager`) SQLite database, WAL logs, and backups.
- **Memory:** Minimum 2 GB RAM (4 GB+ recommended when running simultaneous discovery, inventory, and 500+ endpoint polling).

## 2. Managed Endpoint Agent (`EIT-Manager-Agent-Setup-x64.exe`)

| Operating System | Architecture | Target Framework / Binary | Support Status | Notes |
| --- | --- | --- | --- | --- |
| Windows 11 Pro / Enterprise | x64 | `.NET 8.0-windows` Self-Contained (`win-x64`) | Supported | Full telemetry, diagnostics, WMI/CIM, event logs, software inventory |
| Windows 10 Pro / Enterprise / LTSC | x64 | `.NET 8.0-windows` Self-Contained (`win-x64`) | Supported | Full telemetry, diagnostics, WMI/CIM, event logs, software inventory |
| Windows Server 2016 / 2019 / 2022 | x64 | `.NET 8.0-windows` Self-Contained (`win-x64`) | Supported | Domain Controllers / Member Servers telemetry & service monitoring |
| Windows 7 SP1 | x64 | — | Legacy / Limited | .NET 8 officially targets Windows 10 1607+ / Server 2012 R2+ with KB/UCRT; Win7 endpoints without .NET 8 support should remain agentless (WMI/ICMP/AD telemetry) or use dedicated down-level collector |

## 3. Verification Boundaries
- **Verified on Build Host:** TypeScript, pilot test suites, C# Agent unit tests (`EndpointManagementAgent.Tests`), standalone SQLite migration, and bundled runtime verification on Windows x64 (`win-x64`).
- **Clean-VM Offline Installation:** To be executed on an air-gapped Windows 10/11 x64 or Server 2019/2022 VM prior to wide enterprise rollout.
- **Code Signing Status:** Executables in the release candidate build are currently **unsigned** (no enterprise Authenticode certificate supplied in build environment); Windows SmartScreen warnings are expected until signed with an internal PKI or EV code-signing certificate.
