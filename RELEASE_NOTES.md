# Enterprise IT Network Manager v2.0.0 — Release Notes

**Release Version:** `2.0.0` (`Build 20261205.3`)  
**Release Date:** `2026-12-05`  
**Target Platform:** Windows 10 / Windows 11 / Windows Server 2016–2025 (x64)

---

## Release Deliverables (`release/`)
- **Management Console & Server Installer:** `Enterprise-IT-Network-Manager-Setup-x64.exe` (`154,261,539` bytes / `147.12` MiB)
  - SHA-256: `f5b3f1da1268c325c5a5ad5df9041431ca06b68ae0120413b4f4df46ec97bfc4`
- **Endpoint Agent Offline Installer:** `EIT-Manager-Agent-Setup-x64.exe` (`24,345,291` bytes / `23.22` MiB)
  - SHA-256: `a60335c8fe836ff6ac30095a762badd004b77b3ddd9c48715db55a65f2b41ff7`
- **Clean Source Archive:** `Enterprise-IT-Network-Manager-Source.zip` (`1,464,905` bytes / `1.4` MiB, `367` entries, zero leaked env/DB/build artifacts)
  - SHA-256: `74cd43f90b1f90ea31fc9c42319c8fbcfb05c7118ee149070a41ac82ce386b06`

---

## Key Capabilities & Improvements in v2.0.0

### 1. Standalone Windows Desktop Console (Electron v34.3.2)
- Self-contained Windows x64 Electron shell (`Enterprise IT Network Manager.exe`) with single-instance lock, system tray integration, splash startup progress, first-run configuration wizard, About dialog (`/api/v1/system/version`), and safe external-navigation restrictions.
- Zero runtime internet requirements: bundles Node.js `v24.19.0` (`win32-x64`), prebuilt native `better-sqlite3` (`win32-x64.node`), `bcryptjs`, `ldapjs`, self-hosted Tajawal/Inter `.woff2` fonts (`15` font files), and custom SVG/ICO brand assets.
- Safe first-run wizard (`desktop/wizard.html` + `desktop/runtime-manager.cjs`) validating local network interface bind IPs, generating unique per-machine 256-bit cryptographic keys (`AUTH_SECRET`, `ENCRYPTION_MASTER_KEY`, `SWITCH_CONFIG_KEY`, `AD_CONFIG_KEY`, `SNMP_CONFIG_KEY`), and keeping discovery and software deployment disabled until explicitly authorized.
- Startup diagnostics & recovery on `splash.html` (**Retry Startup**, **Start Service (Admin)**, **Change Settings (Wizard)**, **Open Local Logs**).

### 2. Enterprise Management Server Mode (.NET 8 Windows Service Supervisor)
- Self-contained `EITServiceHost.exe` running as `EnterpriseITNetworkManagerService` under `NT AUTHORITY\NetworkService`.
- Runs pre-flight standalone SQLite migrations (`migrate-standalone.cjs`) with automatic pre-migration backups before launching Next.js `server.js` and `scripts/worker.cjs` with bounded restart supervision and clean process-tree teardown.
- Fixed `EITServiceHost` directory resolution (`ResolveInstallDir`), `job_queue` maintenance query (`worker_heartbeat_at`/`started_at`/`created_at`), and setup/permission error diagnostics (`actions.ts` + `checkDataDirWritable`).

### 3. Self-Contained C# Endpoint Agent (`EIT-Manager-Agent-Setup-x64.exe`)
- Packaged `.NET 8.0-windows` (`win-x64`, `PublishSingleFile=true`, `SelfContained=true`) Agent installer supporting interactive GUI or silent CLI parameters (`/SERVERURL=`, `/PINSHA256=`, `/TOKEN=`).
- Stores optional one-time bootstrap tokens locally in `%ProgramData%\EndpointManagementAgent\state\enrollment.token` (protected via Windows DPAPI after enrollment) — no credentials baked into installer binaries.
- Resolved .NET `IOptions` duplicate-array binding in `AgentOptions.cs` + `Program.cs` (`AllowedJobTypes`) so `EndpointManagementAgent.exe` validates cleanly on service startup.

---

## Known Limitations & Operational Notices
1. **Authenticode Code Signing:** Installers and EXEs in this release are currently **unsigned** (no code-signing certificate was supplied in the build environment). Windows SmartScreen warnings may appear on endpoints until signed by your organization's internal PKI or public EV certificate.
2. **Clean VM Verification:** Bundled Node runtime, SQLite migrations (`43` tables), HTTP server endpoints, worker tick execution, C# unit tests, and TS/JS test suites are verified locally against isolated temporary directories; clean-slate air-gapped Windows 10/11/Server 2019/2022 VM testing should be executed before broad rollout.
