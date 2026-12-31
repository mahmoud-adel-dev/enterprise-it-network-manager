# Unified installer candidate (not a built release)
- Main installer always registers the existing Windows service. Desktop UI attaches to it; no duplicate local backend fallback when the configured service is unavailable.
- The installer offers one explicit network authorization task. Select it for authorized private LAN discovery; existing enablement and CIDR restrictions are retained on upgrades. No firewall or RBAC bypass. No new recurring scan scheduler is introduced.
- Physical-looking adapter names are preferred over common virtual adapters; this is a heuristic, not default-route detection. Virtual adapters remain available for manual selection.
- New server bootstrap defaults to loopback; existing bind address and port are preserved. Remote agents require a deliberately configured LAN binding and appropriate firewall policy.
- Existing desktop-only configuration at the standard local path blocks a unified upgrade pending data migration. Custom data paths and upgrades with both stores need manual verification. Back up database and encryption keys before upgrading.
- Node syntax checks and the isolated configuration test ran on Linux. Inno Setup compilation, dependency install, full tests, Windows service startup, ACLs, live discovery and installer execution were not verified.
- Windows build: install repository prerequisites (Node 24, pnpm, .NET SDK and Inno Setup 6), run `pnpm install --frozen-lockfile`, then `pnpm run release:windows`. Existing pipeline outputs `release/Enterprise-IT-Network-Manager-Setup-x64.exe` if successful.
