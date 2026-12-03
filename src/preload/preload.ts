// Runs in the window before the page, with access to Electron's IPC. It exposes one small, typed API
// (window.ghost) and nothing else, so the page itself never touches Node or the file system.
import { contextBridge, ipcRenderer } from 'electron';
import type { ChatEvent, GhostApi, UpdateState } from '../shared/api';

const api: GhostApi = {
  info: () => ipcRenderer.invoke('app:info'),
  authStatus: () => ipcRenderer.invoke('auth:status'),
  signIn: () => ipcRenderer.invoke('auth:signin'),
  signOut: () => ipcRenderer.invoke('auth:signout'),
  setAuthMode: (mode) => ipcRenderer.invoke('auth:mode', mode),
  updateState: () => ipcRenderer.invoke('update:state'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate(cb) {
    const fn = (_: unknown, u: UpdateState) => cb(u);
    ipcRenderer.on('update:state', fn);
    return () => ipcRenderer.removeListener('update:state', fn);
  },
  setKey: (key) => ipcRenderer.invoke('key:set', key),
  clearKey: () => ipcRenderer.invoke('key:clear'),
  send: (text) => ipcRenderer.invoke('chat:send', text),
  stop: () => ipcRenderer.invoke('chat:stop'),
  clear: () => ipcRenderer.invoke('chat:clear'),
  hide: () => ipcRenderer.invoke('win:hide'),
  onChat(cb) {
    const fn = (_: unknown, e: ChatEvent) => cb(e);
    ipcRenderer.on('chat:event', fn);
    return () => ipcRenderer.removeListener('chat:event', fn);
  },
  onShown(cb) {
    const fn = () => cb();
    ipcRenderer.on('win:shown', fn);
    return () => ipcRenderer.removeListener('win:shown', fn);
  },
};

contextBridge.exposeInMainWorld('ghost', api);
