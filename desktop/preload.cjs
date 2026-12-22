'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('creoDesktop', {
  isDesktop: true,
  // Raised together with SHELL_LEVEL in public/js/creo.js when the page starts to need a newer window.
  level: 2,
  platform: process.platform,
  // Real path of a dropped or picked file, so the app reads it in place instead of copying it.
  getPathForFile: file => { try { return webUtils.getPathForFile(file) || ''; } catch { return ''; } },
  selectDirectory: defaultPath => ipcRenderer.invoke('dialog:select-directory', defaultPath),
  openPath: targetPath => ipcRenderer.invoke('shell:open-path', targetPath),
  revealPath: targetPath => ipcRenderer.invoke('shell:reveal-path', targetPath),
  setTheme: theme => ipcRenderer.invoke('window:set-theme', theme),
  showMenu: pos => ipcRenderer.invoke('window:show-menu', pos),
  toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  // 'enabled' when a graphics card draws the window.
  drawing: () => ipcRenderer.invoke('window:drawing'),
  // Export state for the taskbar: { progress: 0–1 } while something runs, null when idle.
  setWork: work => ipcRenderer.invoke('window:set-work', work),
  // System notification, shown only when the window is in the background.
  notify: message => ipcRenderer.invoke('window:notify', message)
});
