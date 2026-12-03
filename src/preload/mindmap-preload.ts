// The Mind Maps window's bridge (window.maps).
import { contextBridge, ipcRenderer } from 'electron';
import type { MapsApi } from '../shared/api';

const on = (channel: string, cb: (id: string) => void) => {
  const fn = (_: unknown, id: string) => cb(id);
  ipcRenderer.on(channel, fn);
  return () => { ipcRenderer.removeListener(channel, fn); };
};

const api: MapsApi = {
  list: () => ipcRenderer.invoke('maps:list'),
  get: (id) => ipcRenderer.invoke('maps:get', id),
  save: (m) => ipcRenderer.invoke('maps:save', m),
  create: (title) => ipcRenderer.invoke('maps:create', title),
  remove: (id) => ipcRenderer.invoke('maps:remove', id),
  expand: (mapId, nodeId) => ipcRenderer.send('maps:expand', mapId, nodeId),
  onChanged: (cb) => on('maps:changed', cb),
  onShow: (cb) => on('maps:show', cb),
  close: () => ipcRenderer.send('maps:close'),
  minimize: () => ipcRenderer.send('maps:min'),
  toggleMaximize: () => ipcRenderer.send('maps:max'),
};

contextBridge.exposeInMainWorld('maps', api);
