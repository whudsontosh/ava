// The tray panel's bridge (window.ghost): the only way the panel page can reach the app.
import { contextBridge, ipcRenderer } from 'electron';
import type { GhostApi, UpdateState } from '../shared/api';

const on = <T>(channel: string, cb: (v: T) => void) => {
  const fn = (_: unknown, v: T) => cb(v);
  ipcRenderer.on(channel, fn);
  return () => { ipcRenderer.removeListener(channel, fn); };
};

const api: GhostApi = {
  info: () => ipcRenderer.invoke('app:info'),
  authStatus: () => ipcRenderer.invoke('auth:status'),
  signIn: () => ipcRenderer.invoke('auth:signin'),
  signOut: () => ipcRenderer.invoke('auth:signout'),
  setAuthMode: (mode) => ipcRenderer.invoke('auth:mode', mode),
  setKey: (key) => ipcRenderer.invoke('key:set', key),
  clearKey: () => ipcRenderer.invoke('key:clear'),
  settings: () => ipcRenderer.invoke('settings:get'),
  set: (key, value) => ipcRenderer.invoke('settings:set', key, value),
  memory: () => ipcRenderer.invoke('memory:list'),
  forget: (id) => ipcRenderer.invoke('memory:forget', id),
  onMemory: (cb) => on<void>('memory:changed', cb),
  mcpList: () => ipcRenderer.invoke('mcp:list'),
  mcpEnable: (name, on) => ipcRenderer.invoke('mcp:enable', name, on),
  mcpImport: () => ipcRenderer.invoke('mcp:import'),
  mcpOpenFile: () => ipcRenderer.send('mcp:open'),
  calendars: () => ipcRenderer.invoke('cal:list'),
  addCalendar: (name, url) => ipcRenderer.invoke('cal:add', name, url),
  removeCalendar: (id) => ipcRenderer.invoke('cal:remove', id),
  showSchedule: () => ipcRenderer.send('cal:show'),
  openMindmaps: () => ipcRenderer.send('maps:open'),
  openProjects: () => ipcRenderer.send('projects:openFromPanel'),
  history: () => ipcRenderer.invoke('history:list'),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  onHistory: (cb) => on<void>('history:changed', cb),
  quickAsk: (text) => ipcRenderer.send('panel:ask', text),
  askArea: () => ipcRenderer.send('panel:area'),
  updateState: () => ipcRenderer.invoke('update:state'),
  checkUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate: (cb) => on<UpdateState>('update:state', cb),
  setShortcut: (name, accel) => ipcRenderer.invoke('shortcut:set', name, accel),
  workflows: () => ipcRenderer.invoke('wf:list'),
  runWorkflow: (id) => ipcRenderer.send('wf:run', id),
  deleteWorkflow: (id) => ipcRenderer.invoke('wf:delete', id),
  onWorkflows: (cb) => on<void>('wf:changed', cb),
  briefingNow: () => ipcRenderer.send('briefing:now'),
  openHome: () => ipcRenderer.send('home:open'),
  checkEmail: () => ipcRenderer.send('email:check'),
  selfTest: () => ipcRenderer.invoke('selftest:run'),
  voiceState: () => ipcRenderer.invoke('voice:state'),
  setGeminiKey: (key) => ipcRenderer.invoke('gemini:set', key),
  clearGeminiKey: () => ipcRenderer.invoke('gemini:clear'),
  testGemini: () => ipcRenderer.invoke('gemini:test'),
  talkNow: () => ipcRenderer.send('talk:now'),
  onVoice: (cb) => on<void>('voice:changed', cb),
  hide: () => ipcRenderer.send('panel:hide'),
  quit: () => ipcRenderer.send('app:quit'),
  onShown: (cb) => on<void>('panel:shown', cb),
  onAuth: (cb) => on<void>('auth:changed', cb),
  phone: () => ipcRenderer.invoke('phone:state'),
  phoneSet: (key, value) => ipcRenderer.invoke('phone:set', key, value),
  phoneServe: () => ipcRenderer.invoke('phone:serve'),
  phonePair: () => ipcRenderer.invoke('phone:pair'),
  phoneRemove: (id) => ipcRenderer.invoke('phone:remove', id),
  phoneTest: () => ipcRenderer.invoke('phone:test'),
  phoneFolder: () => ipcRenderer.send('phone:folder'),
  onPhone: (cb) => on<void>('phone:changed', cb),
};

contextBridge.exposeInMainWorld('ghost', api);
