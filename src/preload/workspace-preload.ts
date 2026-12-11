// The Workspace window's bridge (window.ws).
import { contextBridge, ipcRenderer } from 'electron';
import type { WsApi } from '../shared/api';

const on = <T>(channel: string, cb: (v: T) => void) => {
  const fn = (_: unknown, v: T) => cb(v);
  ipcRenderer.on(channel, fn);
  return () => { ipcRenderer.removeListener(channel, fn); };
};

const api: WsApi = {
  list: () => ipcRenderer.invoke('ws:list'),
  get: (id) => ipcRenderer.invoke('ws:get', id),
  current: () => ipcRenderer.invoke('ws:current'),
  open: (id) => ipcRenderer.invoke('ws:open', id),
  create: (title) => ipcRenderer.invoke('ws:create', title),
  rename: (id, title) => ipcRenderer.invoke('ws:rename', id, title),
  remove: (id) => ipcRenderer.invoke('ws:remove', id),
  removeStep: (id, step) => ipcRenderer.invoke('ws:removeStep', id, step),
  slider: (id, name, value) => ipcRenderer.invoke('ws:slider', id, name, value),
  view: (id, x, y) => ipcRenderer.invoke('ws:view', id, x, y),
  ask: (text, withScreen) => ipcRenderer.invoke('ws:ask', text, withScreen),
  stop: () => ipcRenderer.invoke('ws:stop'),
  confirm: (id, yes) => ipcRenderer.send('ws:confirmed', id, yes),
  onChat: (cb) => on('ws:chat', cb),
  onConfirm: (cb) => on('ws:confirm', cb),
  onStatus: (cb) => on('ws:status', cb),
  onChanged: (cb) => on('ws:changed', cb),
  onShow: (cb) => on('ws:show', cb),
  close: () => ipcRenderer.send('ws:close'),
  minimize: () => ipcRenderer.send('ws:min'),
  toggleMaximize: () => ipcRenderer.send('ws:max'),
};

contextBridge.exposeInMainWorld('ws', api);
