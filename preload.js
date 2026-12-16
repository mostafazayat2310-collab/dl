const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  list: () => ipcRenderer.invoke('dl:list'),
  add: (urls) => ipcRenderer.invoke('dl:add', urls),
  pause: (id) => ipcRenderer.invoke('dl:pause', id),
  resume: (id) => ipcRenderer.invoke('dl:resume', id),
  remove: (id) => ipcRenderer.invoke('dl:remove', id),
  open: (id) => ipcRenderer.invoke('dl:open', id),
  folder: (id) => ipcRenderer.invoke('dl:folder', id),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (s) => ipcRenderer.invoke('settings:set', s),
  pickDir: () => ipcRenderer.invoke('settings:pickDir'),
  onUpdate: (cb) => ipcRenderer.on('dl:update', (_e, l) => cb(l)),
});
