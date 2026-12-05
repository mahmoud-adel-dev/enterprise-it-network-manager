# Enterprise IT Network Manager v2.0.0 — Offline Installation & Runtime Test Report

**Build Timestamp:** `2026-12-05`  
**Pipeline Command:** `pnpm run release:windows` (`scripts/release.ps1`)  
**Pipeline Result:** **PASSED (`exit code 0`, duration `6m28s`)**

---

## 1. Automated Code Quality & Unit/Integration Test Suites
Executed automatically inside `scripts/release.ps1` (`STEP 1/6` and `STEP 3/6`):

| Suite | Command | Result | Scope Notes |
| --- | --- | --- | --- |
| TypeScript Static Check | `pnpm run typecheck` (`tsc --noEmit`) | **Passed** | Full project TypeScript compilation |
| Pilot Core Tests | `pnpm run test:pilot` | **61/61 Passed** (`0` failed, `0` skipped) | Cisco config parsing, vault encryption, domain readiness, LAN CIDR scope |
| Discovery Parser Tests | `pnpm run test:discovery` | **Passed** | IP/CIDR/hostname parsing |
| Switch Service Integration | `pnpm run test:switch-service` | **1/1 Passed** | Temp SQLite snapshot, approval, review, audit |
| Phase 2 & 3 Suites | `tsx --test tests\*.test.cjs` | **97/97 Passed** (`0` failed, `0` skipped) | Auth, rate limiter, migrations 0000->0003, diagnostics, worker state machine, topology scaling |
| C# Endpoint Agent Tests | `D:\dotnet\dotnet.exe test agent\EndpointManagementAgent.sln -c Release` | **3/3 Passed** (`0` failed, `0` skipped) | Heartbeat contract, diagnostic allowlist, `appsettings.json` `AllowedJobTypes` non-duplicate binding |
| `EITServiceHost` Build | `dotnet publish service-host\EITServiceHost.csproj -c Release -r win-x64` | **0 Warnings, 0 Errors** | Self-contained single-file Windows Service supervisor |

---

## 2. Bundled Offline Package Verification (`scripts/verify-offline-package.ps1`)
Executed against the packaged distribution folder (`build\desktop-packaged\Enterprise IT Network Manager-win32-x64`):
- **Required Artifacts Verified:**
  - `Enterprise IT Network Manager.exe`, `resources\app\{main.cjs, preload.cjs, assets\app.ico}`
  - `resources\agent\EIT-Manager-Agent-Setup-x64.exe`
  - `resources\runtime\node\node.exe` (`v24.19.0`)
  - `resources\runtime\service\EITServiceHost.exe`
  - `resources\runtime\app\{server.js, scripts\worker.cjs, scripts\migrate-standalone.cjs, migrations\meta\_journal.json, public\logo.svg, public\favicon.ico}`
  - `release\EIT-Manager-Agent-Setup-x64.exe` & `release\Enterprise-IT-Network-Manager-Setup-x64.exe`
- **Secret Leak Check:** Passed (confirmed zero `.env`, `.env.local`, or `data/` files present in staged runtime `app` directory).
- **Offline Self-Hosted Font Check:** Confirmed **`15` local `.woff2` font assets** inside `.next\static\media`.
- **Packaged Migration & Native Binary Test (Temp DB):**
  - Executed bundled `node.exe scripts\migrate-standalone.cjs` against an isolated temp folder (`%TEMP%\eit-verify-...`) -> `OFFLINE_PACKAGE_DB_MIGRATION_AND_NATIVE_OK tables=43`.
  - Verified native `better-sqlite3` (`win32-x64.node`), `bcryptjs`, and `ldapjs` load directly under bundled `node.exe`.
- **Packaged Worker Tick Test:**
  - Verified `node.exe -c scripts\worker.cjs` and ran a live 1.5s maintenance worker tick against migrated temp DB -> `OFFLINE_WORKER_MAINTENANCE_TICK_OK`.

---

## 3. Isolated End-to-End Live Packaged Server + Worker Test
Executed post-release against exact packaged files in `build\desktop-packaged\Enterprise IT Network Manager-win32-x64\resources\runtime\` using an isolated temp `EIT_DATA_DIR` and ephemeral 256-bit keys:
- `migrate-standalone.cjs` applied `0000` -> `0003` cleanly (`applied=4 totalJournal=4`).
- `server.js` booted and served:
  - `GET /api/v1/system/version`: **HTTP 200** (`health.ok: true`, `databaseReady: true`, `migration0003Applied: true`, `setupComplete: false`)
  - `GET /setup`: **HTTP 200**
  - `GET /login`: **HTTP 307** (redirects unconfigured fresh install cleanly to `/setup`)
  - `GET /logo.svg`: **HTTP 200**
  - `GET /favicon.ico`: **HTTP 200**
  - External Google Fonts URLs (`fonts.googleapis.com` / `fonts.gstatic.com`) in `/setup` + `/login`: **`false`** (`0` occurrences)
- `worker.cjs` remained running cleanly without error (`[Worker] Maintenance worker started (interval=10s, maxConcurrency=5).`).
- `Enterprise-IT-Network-Manager-Source.zip` verified via `System.IO.Compression.ZipFile`: **`367` entries, `0` leaked `.env.local`, `node_modules`, `data`, `.sqlite`, `build`, `release`, `.git`, `.next`, or `.rar` files**.

---

## 4. Real Host Smoke Issues Diagnosed & Fixed During Release Qualification
1. **Wizard Bind Host (`192.168.0.1`) `EADDRNOTAVAIL`:** Added NIC IP validation via `os.networkInterfaces()`, socket error classification, `<datalist>` of local adapters, and splash **Change Settings (Wizard)** action.
2. **ProgramData `SQLITE_READONLY` & `EITServiceHost` Path Bug:** Fixed `ResolveInstallDir()` in `service-host/Program.cs` (`".."` instead of `"..", ".."`), waited up to 10s for `SERVER_SERVICE` warmup in `main.cjs`, added `checkDataDirWritable()` + **Start Service (Admin)** button, and added `runasoriginaluser` to Inno `[Run]`.
3. **Agent `AllowedJobTypes` Duplicate Validation Crash:** Changed `AgentOptions.AllowedJobTypes` default initializer to `[]` + `PostConfigure<AgentOptions>` fallback so `.NET ConfigurationBinder` does not duplicate `appsettings.json` array entries.
4. **Worker `locked_until` Column Error on Fresh DB:** Updated `scripts/worker.cjs` query on `job_queue` to use `COALESCE(worker_heartbeat_at, started_at, created_at) < ?` matching the SQLite migration schema.

---

## 5. Pending External Environments (Not Executed Here)
- **Clean-Slate Air-Gapped VM Verification:** Full GUI installation and uninstallation walkthrough on an external clean Windows 10, Windows 11, and Windows Server VM with no Node.js / .NET SDK installed (local machine has Node.js and .NET SDK on disk, though isolated tests ran exclusively against the bundled binaries inside `resources\runtime`).
- **Live Domain Controller / Cisco Switch Hardware Verification:** Per project constraints, no live domain join, switch config push, or subnet discovery scan was executed against production hardware during packaging.
