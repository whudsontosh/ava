// The Projects window's bridge (window.projects).
import { contextBridge, ipcRenderer } from 'electron';
import type { ProjectsApi } from '../shared/api';

const on = <T>(channel: string, cb: (v: T) => void) => {
  const fn = (_: unknown, v: T) => cb(v);
  ipcRenderer.on(channel, fn);
  return () => { ipcRenderer.removeListener(channel, fn); };
};

const api: ProjectsApi = {
  list: () => ipcRenderer.invoke('projects:list'),
  get: (id) => ipcRenderer.invoke('projects:get', id),
  create: (name) => ipcRenderer.invoke('projects:create', name),
  update: (id, patch) => ipcRenderer.invoke('projects:update', id, patch),
  remove: (id) => ipcRenderer.invoke('projects:remove', id),
  forget: (id, factId) => ipcRenderer.invoke('projects:forget', id, factId),
  addFile: (id, name, text) => ipcRenderer.invoke('projects:addFile', id, name, text),
  removeFile: (id, name) => ipcRenderer.invoke('projects:removeFile', id, name),
  newThread: (id) => ipcRenderer.invoke('projects:newThread', id),
  latestThread: (id) => ipcRenderer.invoke('projects:latestThread', id),
  renameThread: (id, tid, title) => ipcRenderer.invoke('projects:renameThread', id, tid, title),
  removeThread: (id, tid) => ipcRenderer.invoke('projects:removeThread', id, tid),
  messages: (id, tid) => ipcRenderer.invoke('projects:messages', id, tid),
  open: (id, tid) => ipcRenderer.invoke('projects:open', id, tid),
  ask: (text) => ipcRenderer.invoke('projects:ask', text),
  stop: () => ipcRenderer.invoke('projects:stop'),
  confirm: (id, yes) => ipcRenderer.send('projects:confirmed', id, yes),
  onChat: (cb) => on('projects:chat', cb),
  onConfirm: (cb) => on('projects:confirm', cb),
  onStatus: (cb) => on('projects:status', cb),
  onChanged: (cb) => on('projects:changed', cb),
  onShow: (cb) => on('projects:show', cb),
  close: () => ipcRenderer.send('projects:close'),
  minimize: () => ipcRenderer.send('projects:min'),
  toggleMaximize: () => ipcRenderer.send('projects:max'),
};

contextBridge.exposeInMainWorld('projects', api);
