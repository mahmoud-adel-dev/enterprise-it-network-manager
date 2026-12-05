'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  screen,
  shell,
} = require('electron');

const rm = require('./runtime-manager.cjs');

let mainWindow = null;
let splashWindow = null;
let wizardWindow = null;
let wizardSubmitted = false;
let aboutWindow = null;
let tray = null;

let serverProc = null;
let workerProc = null;
let isQuitting = false;
let attachedService = false;
let activeRuntimeConfig = null;
let lastStartupError = null;
let paths = null;

// Single-instance desktop lock: never allow duplicate GUI shells
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const target = mainWindow || wizardWindow || splashWindow;
    if (target && !target.isDestroyed()) {
      if (target.isMinimized()) target.restore();
      target.show();
      target.focus();
    }
  });
}

function getWindowStatePath() {
  return activeRuntimeConfig
    ? path.join(activeRuntimeConfig.dataDir, 'config', 'window-state.json')
    : path.join(app.getPath('userData'), 'window-state.json');
}

function loadWindowState() {
  const defaultState = { width: 1360, height: 840, maximized: false };
  try {
    const file = getWindowStatePath();
    if (!fs.existsSync(file)) return defaultState;
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof saved.width !== 'number' || typeof saved.height !== 'number') return defaultState;
    if (typeof saved.x === 'number' && typeof saved.y === 'number') {
      const display = screen.getDisplayMatching({ x: saved.x, y: saved.y, width: saved.width, height: saved.height });
      const b = display.workArea;
      const inBounds = saved.x >= b.x - 100 && saved.y >= b.y - 100 && saved.x < b.x + b.width && saved.y < b.y + b.height;
      if (inBounds) return saved;
    }
    return { width: saved.width, height: saved.height, maximized: Boolean(saved.maximized) };
  } catch {
    return defaultState;
  }
}

function saveWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    const state = { width: bounds.width, height: bounds.height, x: bounds.x, y: bounds.y, maximized };
    const p = getWindowStatePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(state));
  } catch { /* ignore */ }
}

function getAssetPath(name) {
  return path.join(__dirname, 'assets', name);
}

function sendSplashProgress(step, total, label, extra = {}) {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.webContents.send('desktop:startup-progress', { step, total, label, ...extra });
  }
}

function attachSecurityGuards(win, allowedOrigin) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      if (!allowedOrigin || !url.startsWith(allowedOrigin)) {
        shell.openExternal(url).catch(() => {});
        return { action: 'deny' };
      }
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (!allowedOrigin || !targetUrl.startsWith(allowedOrigin)) {
      event.preventDefault();
      if (targetUrl.startsWith('https://') || targetUrl.startsWith('http://')) {
        shell.openExternal(targetUrl).catch(() => {});
      }
    }
  });
}

function createTray() {
  if (tray) return;
  const iconImg = nativeImage.createFromPath(getAssetPath('tray.png'));
  tray = new Tray(iconImg);
  tray.setToolTip('Enterprise IT Network Manager (EIT Manager)');
  const menu = Menu.buildFromTemplate([
    {
      label: 'Show Console',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: 'Open Offline Agent Installer Folder',
      click: () => {
        if (paths && fs.existsSync(paths.agentRoot)) shell.openPath(paths.agentRoot);
      },
    },
    {
      label: 'Open Logs Directory',
      click: () => {
        const logDir = activeRuntimeConfig ? path.join(activeRuntimeConfig.dataDir, 'logs') : app.getPath('logs');
        if (fs.existsSync(logDir)) shell.openPath(logDir);
      },
    },
    { type: 'separator' },
    { label: 'About EIT Manager', click: () => openAboutWindow() },
    { type: 'separator' },
    {
      label: 'Exit',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });
}

function buildAppMenu() {
  const template = [
    {
      label: 'Application',
      submenu: [
        { label: 'About Enterprise IT Network Manager', click: () => openAboutWindow() },
        { type: 'separator' },
        {
          label: 'Open Offline Windows Agent Package',
          click: () => { if (paths && fs.existsSync(paths.agentRoot)) shell.openPath(paths.agentRoot); },
        },
        {
          label: 'Open Persistent Data Folder',
          click: () => { if (activeRuntimeConfig) shell.openPath(activeRuntimeConfig.dataDir); },
        },
        { type: 'separator' },
        { label: 'Exit', accelerator: 'Alt+F4', click: () => { isQuitting = true; app.quit(); } },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Open Logs Directory', click: () => { if (activeRuntimeConfig) shell.openPath(path.join(activeRuntimeConfig.dataDir, 'logs')); } },
        { label: 'About EIT Manager v' + rm.APP_VERSION, click: () => openAboutWindow() },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function openAboutWindow() {
  if (aboutWindow && !aboutWindow.isDestroyed()) {
    aboutWindow.focus();
    return;
  }
  aboutWindow = new BrowserWindow({
    width: 490,
    height: 410,
    resizable: false,
    minimizable: false,
    maximizable: false,
    parent: mainWindow || undefined,
    modal: Boolean(mainWindow),
    icon: getAssetPath('app.ico'),
    title: 'About Enterprise IT Network Manager',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  aboutWindow.setMenuBarVisibility(false);
  aboutWindow.loadFile(path.join(__dirname, 'about.html'));
}

function showSplashWindow() {
  if (splashWindow && !splashWindow.isDestroyed()) return splashWindow;
  splashWindow = new BrowserWindow({
    width: 540,
    height: 330,
    frame: false,
    resizable: false,
    center: true,
    icon: getAssetPath('app.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  splashWindow.loadFile(path.join(__dirname, 'splash.html'));
  return splashWindow;
}

function showWizardWindow() {
  wizardSubmitted = false;
  return new Promise((resolve) => {
    wizardWindow = new BrowserWindow({
      width: 840,
      height: 760,
      resizable: true,
      center: true,
      icon: getAssetPath('app.ico'),
      title: 'Enterprise IT Network Manager — Initial Configuration Wizard',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    wizardWindow.setMenuBarVisibility(false);
    wizardWindow.loadFile(path.join(__dirname, 'wizard.html'));

    wizardWindow.once('closed', () => {
      const saved = wizardSubmitted;
      wizardWindow = null;
      if (!saved && !activeRuntimeConfig) {
        isQuitting = true;
        app.quit();
        resolve(null);
        return;
      }
      resolve(saved ? activeRuntimeConfig : null);
    });
  });
}

async function runStartupPipeline(forceWizard = false) {
  lastStartupError = null;
  const win = showSplashWindow();
  await new Promise((r) => win.webContents.once('did-finish-load', r)).catch(() => {});

  try {
    // Stage 1: Verify bundled application resources
    sendSplashProgress(1, 8, 'Checking application resources & bundled binaries...');
    rm.verifyResources(paths);

    // Stage 2: Check or collect application configuration
    sendSplashProgress(2, 8, 'Checking application configuration & encryption vault...');
    let dataDir = rm.getDefaultDataDir(paths);
    if (forceWizard || !dataDir || !fs.existsSync(path.join(dataDir, 'config', '.env.production'))) {
      win.hide();
      const configured = await showWizardWindow();
      win.show();
      if (!configured) {
        if (forceWizard && dataDir) {
          sendSplashProgress(2, 8, 'Reconfiguration canceled', {
            error: 'Wizard canceled before saving changes. Click Retry Startup or Change Settings (Wizard).',
            logDir: path.join(dataDir, 'logs'),
          });
        }
        return;
      }
      dataDir = configured.dataDir;
    }

    const runtimeCfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config', 'runtime.json'), 'utf8'));
    activeRuntimeConfig = runtimeCfg;
    const envVars = rm.parseEnvFile(path.join(dataDir, 'config', '.env.production'));
    envVars.EIT_DESKTOP_MODE = 'ELECTRON_DESKTOP';

    const baseUrl = `http://${runtimeCfg.connectHost || '127.0.0.1'}:${runtimeCfg.port || 3443}`;
    const versionUrl = `${baseUrl}/api/v1/system/version`;

    // Stage 3: Detect running Windows Service first (avoids touching ProgramData DB directly from un-elevated desktop)
    sendSplashProgress(3, 8, 'Checking Enterprise IT Network Manager Service & database state...');
    let preCheck = await rm.checkHealthUrl(versionUrl);
    if (!preCheck && runtimeCfg.installMode === 'SERVER_SERVICE') {
      // Allow up to 10s if EnterpriseITNetworkManagerService is warming up right after install/boot
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 500));
        preCheck = await rm.checkHealthUrl(versionUrl);
        if (preCheck && preCheck.data && preCheck.data.productName === 'Enterprise IT Network Manager') break;
      }
    }

    if (preCheck && preCheck.data && preCheck.data.productName === 'Enterprise IT Network Manager') {
      attachedService = true;
      sendSplashProgress(5, 8, 'Attached cleanly to Enterprise Windows Service...');
    } else {
      // Stage 4: Local desktop mode requires write access to dataDir & SQLite file
      sendSplashProgress(4, 8, 'Verifying database directory permissions & native SQLite binary...');
      const writeCheck = rm.checkDataDirWritable(dataDir, envVars.DATABASE_PATH);
      if (!writeCheck.ok) {
        if (runtimeCfg.installMode === 'SERVER_SERVICE') {
          throw new Error(
            `Enterprise Server Mode is selected (${dataDir}), but EnterpriseITNetworkManagerService is not reachable on ${baseUrl} ` +
            `and the current Windows user cannot write directly to %ProgramData% (${writeCheck.code}). ` +
            `Click "Install / Start Server Service (Admin)" OR switch to Desktop Mode via "Change Settings (Wizard)".`,
          );
        }
        throw new Error(
          `Database folder "${dataDir}" is not writable under the current Windows account (${writeCheck.code}: ${writeCheck.message}). ` +
          `Click "Change Settings (Wizard)" to pick a user-writable folder.`,
        );
      }

      rm.ensureDataSubdirs(dataDir);
      rm.runBundledNodeSmokeCheck(paths, dataDir, envVars);
      sendSplashProgress(5, 8, 'Checking SQLite schema & running safe migrations...');
      rm.runStandaloneMigrations(paths, envVars);

      const bindHost = runtimeCfg.hostname || '127.0.0.1';
      const checkHost = bindHost === '0.0.0.0' ? '127.0.0.1' : bindHost;
      const portCheck = await rm.checkPortFree(checkHost, Number(runtimeCfg.port || 3443));
      if (!portCheck.ok) {
        if (portCheck.code === 'EADDRNOTAVAIL') {
          throw new Error(
            `Configured bind IP address (${bindHost}) does not exist on any local adapter of this PC. ` +
            `Click "Change Settings (Wizard)" and set Hostname to 127.0.0.1, 0.0.0.0, or one of your PC's local IPs.`,
          );
        }
        if (portCheck.code === 'EACCES') {
          throw new Error(
            `TCP port ${runtimeCfg.port} is reserved/blocked by Windows (Hyper-V/WinNAT). ` +
            `Click "Change Settings (Wizard)" and select a different port such as 3444 or 4443.`,
          );
        }
        throw new Error(
          `Port ${runtimeCfg.port} on ${bindHost} is already occupied by another process (${portCheck.code}). ` +
          `Close the conflicting process or change PORT via "Change Settings (Wizard)".`,
        );
      }
      serverProc = rm.spawnManagedProcess(
        paths.nodeExe,
        paths.serverJs,
        paths.appDir,
        envVars,
        path.join(dataDir, 'logs', 'server-desktop.log'),
      );
      serverProc.on('exit', (code) => {
        if (!isQuitting && code !== 0) {
          dialog.showErrorBox(
            'Backend Process Stopped',
            `The local server exited unexpectedly (code ${code}). Review logs at ${path.join(dataDir, 'logs')}.`,
          );
        }
      });
    }

    // Stage 6: Verify or start Background Worker
    sendSplashProgress(6, 8, 'Initializing Background Maintenance Worker...');
    if (!attachedService && !workerProc) {
      workerProc = rm.spawnManagedProcess(
        paths.nodeExe,
        paths.workerJs,
        paths.appDir,
        envVars,
        path.join(dataDir, 'logs', 'worker-desktop.log'),
      );
      workerProc.on('exit', (code) => {
        if (!isQuitting && code !== 0) {
          setTimeout(() => {
            if (!isQuitting && activeRuntimeConfig) {
              workerProc = rm.spawnManagedProcess(
                paths.nodeExe,
                paths.workerJs,
                paths.appDir,
                envVars,
                path.join(dataDir, 'logs', 'worker-desktop.log'),
              );
            }
          }, 5000);
        }
      });
    }

    // Stage 7: Wait for health verification
    sendSplashProgress(7, 8, 'Verifying application & database health...');
    let healthy = null;
    for (let i = 0; i < 60; i++) {
      healthy = await rm.checkHealthUrl(versionUrl);
      if (healthy && healthy.status === 200 && healthy.data?.health?.ok) break;
      await new Promise((r) => setTimeout(r, 500));
    }

    if (!healthy || !healthy.data?.health?.ok) {
      throw new Error(`Local server did not pass health check at ${versionUrl}. Check ${path.join(dataDir, 'logs', 'server-desktop.log')}.`);
    }

    // Stage 8: Open main interface
    sendSplashProgress(8, 8, 'Opening Enterprise IT Network Manager Console...');
    const winState = loadWindowState();
    const startRoute = healthy.data.health.setupComplete ? '/login' : '/setup';

    mainWindow = new BrowserWindow({
      width: winState.width,
      height: winState.height,
      x: winState.x,
      y: winState.y,
      minWidth: 1024,
      minHeight: 680,
      show: false,
      title: 'Enterprise IT Network Manager',
      icon: getAssetPath('app.ico'),
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });

    if (winState.maximized) mainWindow.maximize();
    attachSecurityGuards(mainWindow, baseUrl);

    mainWindow.on('resize', () => saveWindowState(mainWindow));
    mainWindow.on('move', () => saveWindowState(mainWindow));
    mainWindow.on('close', () => saveWindowState(mainWindow));
    mainWindow.on('closed', () => { mainWindow = null; });

    buildAppMenu();
    createTray();

    await mainWindow.loadURL(`${baseUrl}${startRoute}`);
    mainWindow.show();
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close();
      splashWindow = null;
    }
  } catch (err) {
    lastStartupError = err instanceof Error ? err.message : String(err);
    const logDir = activeRuntimeConfig ? path.join(activeRuntimeConfig.dataDir, 'logs') : paths?.desktopUserDir;
    sendSplashProgress(1, 8, 'Startup encountered an error', {
      error: lastStartupError,
      logDir,
    });
  }
}

function stopChildProcesses() {
  for (const proc of [workerProc, serverProc]) {
    if (!proc || proc.killed) continue;
    try {
      if (process.platform === 'win32' && proc.pid) {
        execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], () => {});
      } else {
        proc.kill('SIGTERM');
      }
    } catch { /* ignore */ }
  }
  workerProc = null;
  serverProc = null;
}

app.whenReady().then(async () => {
  paths = rm.resolvePaths(app.isPackaged, app.getPath('userData'));

  ipcMain.handle('desktop:get-wizard-defaults', () => {
    const existingDir = rm.getDefaultDataDir(paths);
    let existingCfg = null;
    if (existingDir && fs.existsSync(path.join(existingDir, 'config', 'runtime.json'))) {
      try {
        existingCfg = JSON.parse(fs.readFileSync(path.join(existingDir, 'config', 'runtime.json'), 'utf8'));
      } catch { /* ignore */ }
    }
    return {
      machineDataDir: paths.machineDataDir,
      userDataDir: paths.desktopUserDir,
      defaultMode: existingCfg?.installMode || 'DESKTOP',
      defaultDataDir: existingCfg?.dataDir || paths.desktopUserDir,
      defaultBackupDir: existingCfg ? path.join(existingCfg.dataDir, 'backups') : path.join(paths.desktopUserDir, 'backups'),
      defaultPort: existingCfg?.port || 3443,
      defaultHostname: existingCfg?.hostname || '127.0.0.1',
      defaultOrg: existingCfg?.organizationName || 'Corporate IT Operations',
      localIps: rm.getLocalIpv4Addresses(),
    };
  });

  ipcMain.handle('desktop:browse-dir', async (_evt, defaultPath) => {
    const res = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: defaultPath || paths.desktopUserDir,
    });
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('desktop:browse-file', async (_evt, filters) => {
    const res = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: Array.isArray(filters) ? filters : undefined,
    });
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('desktop:submit-wizard', async (_evt, payload) => {
    try {
      activeRuntimeConfig = rm.writeWizardConfiguration(paths, payload || {});
      if (wizardWindow && !wizardWindow.isDestroyed()) {
        wizardSubmitted = true;
        wizardWindow.close();
      }
      return { ok: true, config: activeRuntimeConfig };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Invalid wizard input.' };
    }
  });

  ipcMain.handle('desktop:get-version', () => {
    let bundledNodeVersion = process.versions.node;
    try {
      const { execFileSync } = require('node:child_process');
      bundledNodeVersion = execFileSync(paths.nodeExe, ['-v'], { encoding: 'utf8', timeout: 3000 }).trim();
    } catch { /* fallback */ }
    return {
      productName: 'Enterprise IT Network Manager',
      shortName: 'EIT Manager',
      version: rm.APP_VERSION,
      buildNumber: rm.BUILD_NUMBER,
      releaseDate: rm.RELEASE_DATE,
      installMode: activeRuntimeConfig?.installMode || 'DESKTOP',
      attachedService,
      serverUrl: activeRuntimeConfig ? `http://${activeRuntimeConfig.connectHost || '127.0.0.1'}:${activeRuntimeConfig.port}` : 'N/A',
      dataDir: activeRuntimeConfig?.dataDir || paths.desktopUserDir,
      bundledNodeVersion,
      electronVersion: process.versions.electron,
      chromiumVersion: process.versions.chrome,
    };
  });

  ipcMain.handle('desktop:get-startup-error', () => lastStartupError);
  ipcMain.handle('desktop:retry-startup', () => runStartupPipeline(false));
  ipcMain.handle('desktop:reconfigure-wizard', () => runStartupPipeline(true));
  ipcMain.handle('desktop:install-service-elevated', async () => {
    const svcScript = path.join(__dirname, 'service-manager.ps1');
    const instDir = path.dirname(__dirname);
    const dataDir = activeRuntimeConfig?.dataDir || paths.machineDataDir;
    const args = [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `Start-Process -FilePath powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File "${svcScript}" -Action install -InstallDir "${instDir}" -DataDir "${dataDir}"'`,
    ];
    await new Promise((resolve) => {
      execFile('powershell.exe', args, { windowsHide: true }, () => resolve());
    });
    return runStartupPipeline(false);
  });
  ipcMain.handle('desktop:open-logs', () => {
    const d = activeRuntimeConfig ? path.join(activeRuntimeConfig.dataDir, 'logs') : paths.desktopUserDir;
    fs.mkdirSync(d, { recursive: true });
    shell.openPath(d);
  });
  ipcMain.handle('desktop:open-agent-folder', () => {
    if (fs.existsSync(paths.agentRoot)) shell.openPath(paths.agentRoot);
  });
  ipcMain.handle('desktop:close-current', (evt) => {
    const w = BrowserWindow.fromWebContents(evt.sender);
    if (w && !w.isDestroyed()) w.close();
  });

  await runStartupPipeline();
});

app.on('before-quit', () => {
  isQuitting = true;
  if (mainWindow && !mainWindow.isDestroyed()) saveWindowState(mainWindow);
  stopChildProcesses();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    isQuitting = true;
    stopChildProcesses();
    app.quit();
  }
});
