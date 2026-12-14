// The Mods window's bridge (window.mods).
import { contextBridge, ipcRenderer } from 'electron';
import type { ModsApi } from '../shared/api';

const on = <T>(channel: string, cb: (v: T) => void) => {
  const fn = (_: unknown, v: T) => cb(v);
  ipcRenderer.on(channel, fn);
  return () => { ipcRenderer.removeListener(channel, fn); };
};

const api: ModsApi = {
  list: () => ipcRenderer.invoke('mods:list'),
  save: (mod) => ipcRenderer.invoke('mods:save', mod),
  check: (mod) => ipcRenderer.invoke('mods:check', mod),
  remove: (id) => ipcRenderer.invoke('mods:remove', id),
  enable: (id, on) => ipcRenderer.invoke('mods:enable', id, on),
  run: (id, inputs) => ipcRenderer.invoke('mods:run', id, inputs),
  stop: () => ipcRenderer.invoke('mods:stop'),
  importFile: () => ipcRenderer.invoke('mods:import'),
  exportFile: (id) => ipcRenderer.invoke('mods:export', id),
  ask: (text) => ipcRenderer.invoke('mods:ask', text),
  tools: () => ipcRenderer.invoke('mods:tools'),
  info: () => ipcRenderer.invoke('mods:info'),
  confirm: (id, yes) => ipcRenderer.send('mods:confirmed', id, yes),
  onChanged: (cb) => on<void>('mods:changed', cb),
  onRun: (cb) => on('mods:run-event', cb),
  onShow: (cb) => on('mods:show', cb),
  onConfirm: (cb) => on('mods:confirm', cb),
  close: () => ipcRenderer.send('mods:close'),
  minimize: () => ipcRenderer.send('mods:min'),
  toggleMaximize: () => ipcRenderer.send('mods:max'),
};

contextBridge.exposeInMainWorld('mods', api);
