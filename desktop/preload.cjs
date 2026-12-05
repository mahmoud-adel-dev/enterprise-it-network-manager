'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('eitDesktop', {
  getVersionInfo: () => ipcRenderer.invoke('desktop:get-version'),
  getStartupError: () => ipcRenderer.invoke('desktop:get-startup-error'),
  retryStartup: () => ipcRenderer.invoke('desktop:retry-startup'),
  reconfigureWizard: () => ipcRenderer.invoke('desktop:reconfigure-wizard'),
  installServiceElevated: () => ipcRenderer.invoke('desktop:install-service-elevated'),
  openLogsFolder: () => ipcRenderer.invoke('desktop:open-logs'),
  openAgentFolder: () => ipcRenderer.invoke('desktop:open-agent-folder'),
  browseDirectory: (defaultPath) => ipcRenderer.invoke('desktop:browse-dir', defaultPath),
  browseFile: (filters) => ipcRenderer.invoke('desktop:browse-file', filters),
  getWizardDefaults: () => ipcRenderer.invoke('desktop:get-wizard-defaults'),
  submitWizard: (payload) => ipcRenderer.invoke('desktop:submit-wizard', payload),
  closeWindow: () => ipcRenderer.invoke('desktop:close-current'),
  onStartupProgress: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_evt, payload) => cb(payload);
    ipcRenderer.on('desktop:startup-progress', handler);
    return () => ipcRenderer.removeListener('desktop:startup-progress', handler);
  },
});
