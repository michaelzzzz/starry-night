'use strict';
// 主窗口 preload：暴露 window.starryNight（见 SPEC 第 6 节 app-preload.js）
const { contextBridge, ipcRenderer } = require('electron');

const platform = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux';

contextBridge.exposeInMainWorld('starryNight', {
  platform,
  getState: () => ipcRenderer.invoke('app:getState'),
  onState: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_e, state) => cb(state);
    ipcRenderer.on('app:state', listener);
    return () => ipcRenderer.removeListener('app:state', listener);
  },
  setAllowRemote: (v) => ipcRenderer.invoke('app:setAllowRemote', v),
  setVerifyMode: (mode) => ipcRenderer.invoke('app:setVerifyMode', mode),
  refreshTempCode: () => ipcRenderer.invoke('app:refreshTempCode'),
  setFixedPassword: (pw) => ipcRenderer.invoke('app:setFixedPassword', pw),
  setSettings: (partial) => ipcRenderer.invoke('app:setSettings', partial),
  connect: (targetId) => ipcRenderer.invoke('app:connect', targetId),
  getDevices: () => ipcRenderer.invoke('app:getDevices'),
  setDeviceFavorite: (id, fav) => ipcRenderer.invoke('app:setDeviceFavorite', id, fav),
  setDeviceRemark: (id, remark) => ipcRenderer.invoke('app:setDeviceRemark', id, remark),
  removeDevice: (id) => ipcRenderer.invoke('app:removeDevice', id),
  clearDevicePassword: (id) => ipcRenderer.invoke('app:clearDevicePassword', id),
  copyText: (text) => ipcRenderer.invoke('app:copyText', text),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  checkPermissions: (opts) => ipcRenderer.invoke('app:checkPermissions', opts),
  openPermissionSettings: (kind) => ipcRenderer.invoke('app:openPermissionSettings', kind),
  getServiceStatus: () => ipcRenderer.invoke('app:getServiceStatus'),
  installService: () => ipcRenderer.invoke('app:installService'),
  quit: () => ipcRenderer.invoke('app:quit'),
  winControl: (action) => ipcRenderer.invoke('app:winControl', action),
  winDragStart: () => ipcRenderer.send('app:winDragStart'),
  winDragMove: () => ipcRenderer.send('app:winDragMove'),
  winDragEnd: () => ipcRenderer.send('app:winDragEnd'),
  onWinMaximized: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_e, maxed) => cb(!!maxed);
    ipcRenderer.on('app:winMaximized', listener);
    return () => ipcRenderer.removeListener('app:winMaximized', listener);
  },
  // 新版本提醒（见 src/main/update.js）
  getUpdate: () => ipcRenderer.invoke('app:getUpdate'),
  checkUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  skipUpdate: (version) => ipcRenderer.invoke('app:skipUpdate', version),
  openUpdate: (kind) => ipcRenderer.invoke('app:openUpdate', kind),
  onUpdate: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_e, msg) => cb(msg);
    ipcRenderer.on('app:update', listener);
    return () => ipcRenderer.removeListener('app:update', listener);
  },
});
