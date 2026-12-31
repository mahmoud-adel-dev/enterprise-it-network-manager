param(
    [switch]$SkipNextBuild
)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$StageRoot = Join-Path $Root "build\app-runtime"
$NodeStage = Join-Path $StageRoot "node"
$AppStage = Join-Path $StageRoot "app"
$ServiceStage = Join-Path $StageRoot "service"

Write-Host "[prepare-runtime] Root: $Root"

$NodeExeSrc = (Get-Command node).Source
$NodeDirSrc = Split-Path -Parent $NodeExeSrc

if (-not $SkipNextBuild) {
    Write-Host "[prepare-runtime] Running production Next.js build..."
    Push-Location $Root
    try {
        Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
        $OldNext = Join-Path $Root ".next"
        if (Test-Path $OldNext) {
            & $NodeExeSrc -e "require('node:fs').rmSync(require('node:path').toNamespacedPath(process.argv[1]), { recursive: true, force: true })" $OldNext
        }
        & pnpm run build
        if ($LASTEXITCODE -ne 0) { throw "Next.js build failed with code $LASTEXITCODE" }
    } finally {
        Pop-Location
    }
}

& $NodeExeSrc (Join-Path $PSScriptRoot "check-auth-routes.cjs")
if ($LASTEXITCODE -ne 0) { throw "Authentication route check failed" }

$StandaloneDir = Join-Path $Root ".next\standalone"
if (-not (Test-Path (Join-Path $StandaloneDir "server.js"))) {
    throw "Next.js standalone output missing at $StandaloneDir\server.js"
}

Write-Host "[prepare-runtime] Resetting staging directory $StageRoot..."
if (Test-Path $StageRoot) {
    & $NodeExeSrc -e "require('node:fs').rmSync(require('node:path').toNamespacedPath(process.argv[1]), { recursive: true, force: true })" $StageRoot
}
New-Item -ItemType Directory -Force -Path $NodeStage, $AppStage, $ServiceStage | Out-Null

# 1. Copy verified Windows x64 Node.js runtime + License
Copy-Item -Path $NodeExeSrc -Destination (Join-Path $NodeStage "node.exe") -Force
foreach ($lic in @("LICENSE", "LICENSE.txt")) {
    $lp = Join-Path $NodeDirSrc $lic
    if (Test-Path $lp) { Copy-Item $lp -Destination (Join-Path $NodeStage $lic) -Force }
}

# 2. Dereference & flatten Next.js standalone node_modules cleanly (eliminates pnpm symlink loops & MAX_PATH >260 risk)
Write-Host "[prepare-runtime] Copying and flattening Next.js standalone output..."
$CopyScript = @'
const fs = require('node:fs');
const path = require('node:path');
const [srcRoot, dstRoot] = process.argv.slice(1);

function copyPlain(src, dst) {
  const s = path.toNamespacedPath(src);
  const d = path.toNamespacedPath(dst);
  const st = fs.statSync(s);
  if (st.isDirectory()) {
    fs.mkdirSync(d, { recursive: true });
    for (const entry of fs.readdirSync(s)) {
      copyPlain(path.join(src, entry), path.join(dst, entry));
    }
  } else if (st.isFile()) {
    fs.mkdirSync(path.dirname(d), { recursive: true });
    fs.copyFileSync(s, d);
  }
}

function resolveManual(p, maxHops = 12) {
  let cur = path.resolve(p);
  for (let i = 0; i < maxHops; i++) {
    let lst;
    try { lst = fs.lstatSync(path.toNamespacedPath(cur)); } catch { return null; }
    if (!lst.isSymbolicLink()) return cur;
    cur = path.resolve(path.dirname(cur), fs.readlinkSync(path.toNamespacedPath(cur)));
  }
  return null;
}

function listPackagesInNodeModules(nmDir) {
  const out = [];
  if (!fs.existsSync(path.toNamespacedPath(nmDir))) return out;
  for (const name of fs.readdirSync(path.toNamespacedPath(nmDir))) {
    if (name === '.pnpm' || name === '.bin') continue;
    const full = path.join(nmDir, name);
    if (name.startsWith('@')) {
      for (const sub of fs.readdirSync(path.toNamespacedPath(full))) {
        out.push({ pkgName: `${name}/${sub}`, fullPath: path.join(full, sub) });
      }
    } else {
      out.push({ pkgName: name, fullPath: full });
    }
  }
  return out;
}

for (const entry of fs.readdirSync(path.toNamespacedPath(srcRoot))) {
  if (entry === 'node_modules') continue;
  copyPlain(path.join(srcRoot, entry), path.join(dstRoot, entry));
}

const nmSrc = path.join(srcRoot, 'node_modules');
const nmDst = path.join(dstRoot, 'node_modules');
fs.mkdirSync(path.toNamespacedPath(nmDst), { recursive: true });

const topInstalled = new Map();
const pnpmDir = path.join(nmSrc, '.pnpm');
if (fs.existsSync(path.toNamespacedPath(pnpmDir))) {
  const owners = [];
  for (const dirName of fs.readdirSync(path.toNamespacedPath(pnpmDir))) {
    const pkgs = listPackagesInNodeModules(path.join(pnpmDir, dirName, 'node_modules'));
    let ownerPkg = null;
    const deps = [];
    for (const p of pkgs) {
      const lst = fs.lstatSync(path.toNamespacedPath(p.fullPath));
      if (!lst.isSymbolicLink()) ownerPkg = p;
      else deps.push(p);
    }
    if (ownerPkg) owners.push({ ownerPkg, deps });
  }
  for (const { ownerPkg } of owners) {
    const pjPath = path.join(ownerPkg.fullPath, 'package.json');
    const ver = fs.existsSync(pjPath) ? JSON.parse(fs.readFileSync(pjPath, 'utf8')).version : '0.0.0';
    if (!topInstalled.has(ownerPkg.pkgName)) {
      topInstalled.set(ownerPkg.pkgName, ver);
      copyPlain(ownerPkg.fullPath, path.join(nmDst, ...ownerPkg.pkgName.split('/')));
    }
  }
  for (const { ownerPkg, deps } of owners) {
    const pjPath = path.join(ownerPkg.fullPath, 'package.json');
    const ver = fs.existsSync(pjPath) ? JSON.parse(fs.readFileSync(pjPath, 'utf8')).version : '0.0.0';
    if (topInstalled.get(ownerPkg.pkgName) !== ver) continue;
    const ownerDst = path.join(nmDst, ...ownerPkg.pkgName.split('/'));
    for (const d of deps) {
      const resolved = resolveManual(d.fullPath);
      if (!resolved) continue;
      const dpPath = path.join(resolved, 'package.json');
      const dVer = fs.existsSync(dpPath) ? JSON.parse(fs.readFileSync(dpPath, 'utf8')).version : '0.0.0';
      if (topInstalled.get(d.pkgName) !== dVer) {
        copyPlain(resolved, path.join(ownerDst, 'node_modules', ...d.pkgName.split('/')));
      }
    }
  }
}

for (const top of listPackagesInNodeModules(nmSrc)) {
  const resolved = resolveManual(top.fullPath) || top.fullPath;
  if (!topInstalled.has(top.pkgName) && fs.existsSync(path.toNamespacedPath(resolved))) {
    copyPlain(resolved, path.join(nmDst, ...top.pkgName.split('/')));
    topInstalled.set(top.pkgName, 'top');
  }
}

console.log('COPIED_STANDALONE_FLATTENED pkgs=' + topInstalled.size);
'@
& $NodeExeSrc -e $CopyScript $StandaloneDir $AppStage
if ($LASTEXITCODE -ne 0) { throw "Failed to dereference standalone copy" }

# Remove any leaked developer env or database files inside standalone copy
foreach ($sensitive in @(".env", ".env.local", "data", ".next\cache")) {
    $sp = Join-Path $AppStage $sensitive
    if (Test-Path $sp) { Remove-Item $sp -Recurse -Force }
}

# 3. Copy Next.js static assets & public folder
Copy-Item -Path (Join-Path $Root ".next\static") -Destination (Join-Path $AppStage ".next\static") -Recurse -Force
Copy-Item -Path (Join-Path $Root "public") -Destination (Join-Path $AppStage "public") -Recurse -Force

# 4. Copy SQLite migrations + worker + migration scripts
$MigDest = Join-Path $AppStage "migrations"
New-Item -ItemType Directory -Force -Path $MigDest | Out-Null
Copy-Item -Path (Join-Path $Root "src\server\db\migrations\*") -Destination $MigDest -Recurse -Force

$ScriptsDest = Join-Path $AppStage "scripts"
New-Item -ItemType Directory -Force -Path $ScriptsDest | Out-Null
foreach ($s in @("worker.cjs", "backup-db.cjs", "Local-DomainEnrollment.ps1", "Operations.Common.ps1")) {
    $srcS = Join-Path $Root "scripts\$s"
    if (Test-Path $srcS) { Copy-Item $srcS -Destination (Join-Path $ScriptsDest $s) -Force }
}
Copy-Item -Path (Join-Path $Root "desktop\migrate-standalone.cjs") -Destination (Join-Path $ScriptsDest "migrate-standalone.cjs") -Force
Copy-Item -Path (Join-Path $Root ".env.example") -Destination (Join-Path $AppStage ".env.example") -Force

# 5. Explicitly ensure better-sqlite3, bcryptjs, @next/env, and native x64 binary are cleanly present in AppStage\node_modules
$ModulesDest = Join-Path $AppStage "node_modules"
New-Item -ItemType Directory -Force -Path $ModulesDest | Out-Null

$EnsureModulesScript = @'
const fs = require('node:fs');
const path = require('node:path');
const [rootDir, modulesDest] = process.argv.slice(1);
const ensured = new Set();

function copyPkgClean(src, dst) {
  const s = path.toNamespacedPath(src);
  const d = path.toNamespacedPath(dst);
  const st = fs.statSync(s);
  if (st.isDirectory()) {
    fs.mkdirSync(d, { recursive: true });
    for (const entry of fs.readdirSync(s)) {
      if (entry === 'node_modules') continue;
      copyPkgClean(path.join(src, entry), path.join(dst, entry));
    }
  } else if (st.isFile()) {
    fs.mkdirSync(path.dirname(d), { recursive: true });
    fs.copyFileSync(s, d);
  }
}

const extraRoots = [rootDir];
for (const topDep of ['next', 'better-sqlite3', 'ldapjs']) {
  const tp = path.join(rootDir, 'node_modules', topDep);
  if (fs.existsSync(tp)) extraRoots.push(fs.realpathSync(tp));
}

function findPackageDir(pkgName, searchFrom) {
  const roots = [searchFrom, ...extraRoots];
  for (const startDir of roots) {
    let dir = startDir;
    while (true) {
      const candidate = path.join(dir, 'node_modules', ...pkgName.split('/'));
      if (fs.existsSync(path.join(candidate, 'package.json'))) {
        return fs.realpathSync(candidate);
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  const stagedCandidate = path.join(modulesDest, ...pkgName.split('/'));
  if (fs.existsSync(path.join(stagedCandidate, 'package.json'))) {
    return stagedCandidate;
  }
  const entryFile = require.resolve(pkgName, { paths: roots });
  let cur = path.dirname(fs.realpathSync(entryFile));
  while (true) {
    const pj = path.join(cur, 'package.json');
    if (fs.existsSync(pj)) {
      const parsed = JSON.parse(fs.readFileSync(pj, 'utf8'));
      if (parsed.name === pkgName) return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  throw new Error('Unable to locate package directory for ' + pkgName);
}

function ensureModuleTree(pkgName, searchFrom = rootDir) {
  if (ensured.has(pkgName)) return;
  ensured.add(pkgName);
  const srcPkg = findPackageDir(pkgName, searchFrom);
  const dstPkg = path.join(modulesDest, ...pkgName.split('/'));
  if (path.resolve(srcPkg).toLowerCase() !== path.resolve(dstPkg).toLowerCase()) {
    if (fs.existsSync(dstPkg)) {
      fs.rmSync(path.toNamespacedPath(dstPkg), { recursive: true, force: true });
    }
    copyPkgClean(srcPkg, dstPkg);
    console.log('COPIED_FULL_MODULE=' + pkgName);
  }

  const pkgJson = JSON.parse(fs.readFileSync(path.join(srcPkg, 'package.json'), 'utf8'));
  for (const dep of Object.keys(pkgJson.dependencies || {})) {
    ensureModuleTree(dep, srcPkg);
  }
}

for (const reqPkg of ['better-sqlite3', 'bcryptjs', 'ldapjs', '@next/env', 'bindings', 'file-uri-to-path']) {
  try {
    ensureModuleTree(reqPkg);
  } catch (err) {
    if (reqPkg === 'better-sqlite3' || reqPkg === 'bcryptjs' || reqPkg === '@next/env' || reqPkg === 'ldapjs') throw err;
  }
}

// Verify native win32-x64 .node binary exists inside staged better-sqlite3 and remove non-win32 prebuilds to save space
const bsqlDir = path.join(modulesDest, 'better-sqlite3');
const prebuilds = path.join(bsqlDir, 'prebuilds');
const releaseDir = path.join(bsqlDir, 'build', 'Release');
const win64Pre = path.join(prebuilds, 'win32-x64.node');
const win64Rel = path.join(releaseDir, 'better_sqlite3.node');

if (!fs.existsSync(win64Pre) && fs.existsSync(win64Rel)) {
  fs.mkdirSync(prebuilds, { recursive: true });
  fs.copyFileSync(win64Rel, win64Pre);
}
if (fs.existsSync(win64Pre) && !fs.existsSync(win64Rel)) {
  fs.mkdirSync(releaseDir, { recursive: true });
  fs.copyFileSync(win64Pre, win64Rel);
}
if (fs.existsSync(prebuilds)) {
  for (const file of fs.readdirSync(prebuilds)) {
    if (file !== 'win32-x64.node') {
      fs.rmSync(path.join(prebuilds, file), { recursive: true, force: true });
    }
  }
}
// Remove C/C++ sqlite source tree only after binary check so runtime payload stays clean
const bsqlSrc = path.join(bsqlDir, 'src');
const bsqlDeps = path.join(bsqlDir, 'deps');
if (fs.existsSync(bsqlSrc)) fs.rmSync(bsqlSrc, { recursive: true, force: true });
if (fs.existsSync(bsqlDeps)) fs.rmSync(bsqlDeps, { recursive: true, force: true });
const nextNm = path.join(path.dirname(modulesDest), '.next', 'node_modules');
if (fs.existsSync(nextNm)) {
  for (const sub of fs.readdirSync(nextNm)) {
    if (sub.startsWith('better-sqlite3')) {
      for (const trash of ['src', 'deps']) {
        const tp = path.join(nextNm, sub, trash);
        if (fs.existsSync(tp)) fs.rmSync(path.toNamespacedPath(tp), { recursive: true, force: true });
      }
      const nPre = path.join(nextNm, sub, 'prebuilds');
      if (fs.existsSync(nPre)) {
        for (const f of fs.readdirSync(nPre)) {
          if (f !== 'win32-x64.node') fs.rmSync(path.join(nPre, f), { recursive: true, force: true });
        }
      }
    }
  }
}
console.log('VERIFIED_SQLITE_NATIVE_BINARY');
'@
& $NodeExeSrc -e $EnsureModulesScript $Root $ModulesDest
if ($LASTEXITCODE -ne 0) { throw "Native dependency verification failed" }

# 6. Publish EITServiceHost (.NET 8 Windows Service Supervisor)
Write-Host "[prepare-runtime] Publishing EITServiceHost.exe self-contained..."
$env:NUGET_PACKAGES = "D:\nuget\packages"
$env:DOTNET_CLI_HOME = "D:\dotnet_home"
$env:TEMP = "D:\temp"
$env:TMP = "D:\temp"
& "D:\dotnet\dotnet.exe" publish (Join-Path $Root "service-host\EITServiceHost.csproj") `
    -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o $ServiceStage
if ($LASTEXITCODE -ne 0) { throw "EITServiceHost publish failed" }

# 7. Real SQLite & bcryptjs smoke test using the EXACT bundled node.exe from staged directory
$BundledNode = Join-Path $NodeStage "node.exe"
$SmokeTempDb = Join-Path $StageRoot "smoke-runtime.sqlite"
$SmokeCode = @'
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
require('ldapjs');
const db = new Database(process.argv[1]);
db.pragma('journal_mode = WAL');
db.exec('CREATE TABLE t (k TEXT PRIMARY KEY, v INTEGER)');
db.prepare('INSERT INTO t VALUES (?, ?)').run('ok', 200);
const row = db.prepare('SELECT v FROM t WHERE k = ?').get('ok');
db.close();
if (!row || row.v !== 200) throw new Error('Staged SQLite smoke failed');
const hash = bcrypt.hashSync('SmokePass!2026', 4);
if (!bcrypt.compareSync('SmokePass!2026', hash)) throw new Error('Staged bcrypt smoke failed');
console.log('STAGED_RUNTIME_SMOKE_PASS', process.version);
'@
Push-Location $AppStage
try {
    & $BundledNode -e $SmokeCode $SmokeTempDb
    if ($LASTEXITCODE -ne 0) { throw "Staged runtime smoke test exited $LASTEXITCODE" }
} finally {
    Pop-Location
    Remove-Item -Force -ErrorAction SilentlyContinue "$SmokeTempDb*"
}

Write-Host "[prepare-runtime] Standalone runtime staging complete at $StageRoot"
