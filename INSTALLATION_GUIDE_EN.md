# Enterprise IT Network Manager — Offline Installation & Deployment Guide (English)

**Version:** 2.0.0  
**Target Platform:** Windows 10 / Windows 11 / Windows Server 2016–2025 (64-bit / x64)

---

## 1. Zero-Internet Prerequisite Design
`Enterprise-IT-Network-Manager-Setup-x64.exe` and `EIT-Manager-Agent-Setup-x64.exe` are completely self-contained offline installers. Destination computers do **not** require Node.js, npm/pnpm, `.NET SDK`, Python, Git, Visual C++ Build Tools, or internet access.

Everything required runs from the installer package:
- Bundled Electron `v34.3.2` desktop console shell (`Enterprise IT Network Manager.exe`)
- Bundled Node.js `v24.19.0` (x64) + native SQLite (`better-sqlite3`) binary + `bcryptjs`
- Compiled Next.js standalone application server (`server.js`) and Background Maintenance Worker (`scripts\worker.cjs`)
- Self-hosted local Tajawal & Inter `.woff2` fonts and enterprise vector SVG/ICO assets
- `.NET 8` self-contained Windows Service supervisor (`EITServiceHost.exe`)
- Embedded offline Windows Endpoint Agent installer (`resources\agent\EIT-Manager-Agent-Setup-x64.exe`)

---

## 2. Installing the Server / Desktop Management Console

1. Copy `Enterprise-IT-Network-Manager-Setup-x64.exe` to the target administrator workstation or Windows Server (USB/LAN share).
2. Double-click `Enterprise-IT-Network-Manager-Setup-x64.exe` (approve Windows UAC elevation prompt). Note: executables in this release build are unsigned; click *More info -> Run anyway* if Windows SmartScreen prompts in an un-enrolled PKI lab.
3. Choose setup language (**English** or **Arabic**).
4. Choose installation directory (default: `C:\Program Files\Enterprise IT Network Manager`).
5. Choose the **Deployment Architecture**:
   - **Desktop Administration Console Mode:** Starts the local Node backend & worker cleanly whenever you launch the desktop app, closing cleanly on exit or tray minimize. Uses `%LOCALAPPDATA%\EnterpriseITNetworkManager` (or a custom directory selected in the First-Run Wizard).
   - **Enterprise Management Server Mode (Windows Service):** Automatically generates unique per-machine cryptographic keys in `%ProgramData%\EnterpriseITNetworkManager\config\.env.production`, initializes and migrates `%ProgramData%\EnterpriseITNetworkManager\database\endpoint-manager.sqlite`, sets `NETWORK SERVICE` ACLs, and installs/starts `EnterpriseITNetworkManagerService`.
6. Launch `Enterprise IT Network Manager` from the Desktop or Start Menu shortcut and complete the web `/setup` initial administrator creation screen.

### Unattended Silent Install Switches (Server / Desktop)
```powershell
# Silent Desktop Console install:
.\Enterprise-IT-Network-Manager-Setup-x64.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /MODE=desktop

# Silent Enterprise Management Server (Windows Service) install:
.\Enterprise-IT-Network-Manager-Setup-x64.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /MODE=server
```

---

## 3. Deploying the Windows Endpoint Agent (`EIT-Manager-Agent-Setup-x64.exe`)

The Agent installer is distributed standalone (`release\EIT-Manager-Agent-Setup-x64.exe`) and is also embedded inside the Console installation at:
`C:\Program Files\Enterprise IT Network Manager\resources\agent\EIT-Manager-Agent-Setup-x64.exe`

Notice: No pre-shared enrollment token or static credential is baked into the installer binary.

### Option A: Interactive GUI Install (Per Endpoint)
1. Run `EIT-Manager-Agent-Setup-x64.exe` as Administrator.
2. Enter:
   - **Management Server URL** (e.g., `https://it-manager.corp.local:3443/`)
   - **Pinned Server TLS Certificate SHA-256** *(optional recommended fingerprint)*
   - **One-Time Enrollment Token** *(optional; written strictly to `%ProgramData%\EndpointManagementAgent\state\enrollment.token` on that endpoint, never embedded in the installer)*
3. Complete the wizard to register and start the `EndpointManagementAgent` Windows Service (`LocalSystem`, `delayed-auto` start with automated failure recovery).

### Option B: Unattended GPO / SCCM / PowerShell Bulk Deployment
```powershell
.\EIT-Manager-Agent-Setup-x64.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART `
  /SERVERURL="https://it-manager.corp.local:3443/" `
  /PINSHA256="<OPTIONAL_CERT_SHA256>" `
  /TOKEN="<OPTIONAL_ONE_TIME_ENROLLMENT_TOKEN>"
```

---

## 4. Persistent Directories, Logs & Upgrades

| Path | Purpose |
| --- | --- |
| `%ProgramData%\EnterpriseITNetworkManager\database\endpoint-manager.sqlite` | Main SQLite database (Server Service Mode) |
| `%LOCALAPPDATA%\EnterpriseITNetworkManager\database\endpoint-manager.sqlite` | Main SQLite database (Desktop Mode) |
| `...\config\.env.production` & `runtime.json` | Machine-local cryptographic keys & network configuration |
| `...\backups\` | Pre-upgrade automatic SQLite snapshots & manual backups |
| `...\logs\` | Desktop, Next.js server, worker, and Windows Service host logs |
| `%ProgramData%\EndpointManagementAgent\state\credentials.dat` | DPAPI-encrypted Agent access credential on managed PCs |

### Upgrading Safely
Running a newer `Enterprise-IT-Network-Manager-Setup-x64.exe` over an existing installation automatically:
1. Stops `EnterpriseITNetworkManagerService` and any running application/runtime executables inside the install folder.
2. Creates a timestamped copy `backups\pre-upgrade-YYYYMMDD-HHMMSS.sqlite`.
3. Updates binaries without overwriting existing databases, `.env.production` secrets, certificates, or logs.

### Uninstalling Safely
Uninstalling stops and removes the Windows Service (`EnterpriseITNetworkManagerService`), deletes program files from `Program Files`, and preserves your persistent database, keys, and backups unless you explicitly confirm permanent removal in the uninstall dialog.
