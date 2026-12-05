# Enterprise IT Network Manager v2.0.0 — Security & Packaging Verification Report

## 1. Secret & Credential Isolation Guarantees
1. **No Development Secrets Packaged:**
   - Verified `build\desktop-packaged\...\resources\runtime\app\` contains zero `.env`, `.env.local`, `.sqlite`, or `data/` files (`verify-offline-package.ps1`).
   - Verified `Enterprise-IT-Network-Manager-Source.zip` excludes `.env.local`, `*.sqlite*`, `data/`, `node_modules/`, `.next/`, `build/`, `release/`, and `.git/` (`ZIP_ENTRIES=367 LEAKS=0`).
2. **Per-Installation Cryptographic Key Generation:**
   - Fresh installations generate distinct random 256-bit hex secrets via `crypto.randomBytes(32).toString('hex')` inside `desktop/runtime-manager.cjs` (`writeWizardConfiguration`) and `desktop/bootstrap-server.cjs`:
     - `AUTH_SECRET`
     - `ENCRYPTION_MASTER_KEY`
     - `SWITCH_CONFIG_KEY`
     - `AD_CONFIG_KEY`
     - `SNMP_CONFIG_KEY`
   - Upgrades never overwrite existing keys (`existingEnv.*` preserved, and Inno `PrepareToInstall` backs up pre-upgrade SQLite DB to `backups\pre-upgrade-*.sqlite`).
3. **Zero Default Admin Passwords & Safe Operational Defaults:**
   - Web `/setup` requires operator creation of the first administrator account matching strong complexity rules (`minLength: 12`, uppercase, lowercase, digit, special character) before setup closes (`isSetupComplete()`).
   - `DISCOVERY_ENABLED=false` and `LAB_ENABLE_SOFTWARE_DEPLOYMENT=false` remain disabled on clean install until explicitly configured by an administrator.
4. **Endpoint Agent Credential Hygiene (`EIT-Manager-Agent-Setup-x64.exe`):**
   - No shared passwords, static enrollment tokens, or private keys are compiled into the Agent installer binary.
   - Optional installer parameter `/TOKEN=` or interactive wizard entry writes ONLY locally on that endpoint to `%ProgramData%\EndpointManagementAgent\state\enrollment.token` (after enrollment, DPAPI protects stored machine credentials in `credentials.dat`).
   - Management API URL defaults to HTTPS (`https://endpoint-manager.example.internal/`), with optional TLS certificate SHA-256 fingerprint pinning (`/PINSHA256=`). HTTP is rejected by `AgentOptionsValidator` unless loopback testing (`AllowHttpForLoopbackDevelopment`) is explicitly used.

---

## 2. Windows Path, Privilege & Service Isolation Architecture
1. **Privilege Separation (`Server Service Mode`):**
   - `EnterpriseITNetworkManagerService` (`EITServiceHost.exe`) runs under low-privilege **`NT AUTHORITY\NetworkService`** rather than `LocalSystem`.
   - `desktop/service-manager.ps1` grants `NT AUTHORITY\NETWORK SERVICE:(OI)(CI)M` ONLY on the dedicated `%ProgramData%\EnterpriseITNetworkManager` directory, keeping it protected from unprivileged standard `BUILTIN\Users` modifications.
   - Post-install `[Run]` in `installer\main.iss` uses `runasoriginaluser`, so the Electron desktop GUI launches under the user's normal security token and connects to the running service over HTTP rather than elevating unnecessarily.
2. **Electron Renderer Sandbox Hardening (`desktop/main.cjs`):**
   - `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true` enforced on all Electron windows (`splashWindow`, `wizardWindow`, `aboutWindow`, `mainWindow`).
   - `will-navigate` and `setWindowOpenHandler` block in-app navigation outside the active local origin, handing external URLs safely to `shell.openExternal`.
3. **Zero `MAX_PATH` Violations During Offline Extract:**
   - `scripts/prepare-runtime.ps1` flattens `.next/standalone/node_modules/.pnpm` junctions, resolving cyclic symlinks cleanly and pruning C/C++ native build sources (`src/`, `deps/`) and non-Win64 SQLite prebuilds.
   - Verified maximum relative path depth inside packaged `Enterprise IT Network Manager-win32-x64` is `128` chars (~`181` chars total under default `C:\Program Files\Enterprise IT Network Manager\`), safely below Windows `260`-character `MAX_PATH`.

---

## 3. Binary Signing & Release Integrity Notice
- **Authenticode Status:** Binaries in `release/` (`Enterprise-IT-Network-Manager-Setup-x64.exe`, `EIT-Manager-Agent-Setup-x64.exe`, `Enterprise IT Network Manager.exe`, `EITServiceHost.exe`, `EndpointManagementAgent.exe`) are **unsigned**. Do not claim signed trust; sign with your enterprise PKI/EV Authenticode timestamped certificate via `signtool.exe` prior to production fleet deployment if Windows SmartScreen or AppLocker enforces signed execution.
- **Integrity Manifest:** Full SHA-256 checksums for all binaries, archives, and release documents are stored in `release/SHA256SUMS.txt`.
