// The overlay page's bridge (window.overlay): the only way it can reach the app.
import { contextBridge, ipcRenderer } from 'electron';
import type { ChatEvent, OverlayApi, OverlayEvent, OverlayOpen } from '../shared/api';

const on = <T>(channel: string, cb: (v: T) => void) => {
  const fn = (_: unknown, v: T) => cb(v);
  ipcRenderer.on(channel, fn);
  return () => { ipcRenderer.removeListener(channel, fn); };
};

const api: OverlayApi = {
  onOpen: (cb) => on<OverlayOpen>('overlay:open', cb),
  onChat: (cb) => on<ChatEvent>('overlay:chat', cb),
  onEvent: (cb) => on<OverlayEvent>('overlay:event', cb),
  onBlur: (cb) => on<void>('overlay:blur', cb),
  ask: (text, withScreen) => ipcRenderer.invoke('overlay:ask', text, withScreen),
  stop: () => ipcRenderer.invoke('overlay:stop'),
  reset: () => ipcRenderer.invoke('overlay:reset'),
  setScreen: (v) => ipcRenderer.invoke('overlay:screen', v),
  confirm: (id, allow) => ipcRenderer.send('overlay:confirm', id, allow),
  areaChosen: (rect) => ipcRenderer.send('overlay:area', rect),
  voiceAudio: (wav) => ipcRenderer.send('overlay:voice', wav),
  talkAudio: (pcm) => ipcRenderer.send('overlay:talkAudio', pcm),
  talkDone: () => ipcRenderer.send('overlay:talkDone'),
  setInteractive: (v) => ipcRenderer.send('overlay:interactive', v),
  idle: () => ipcRenderer.send('overlay:idle'),
  openPanel: () => ipcRenderer.send('overlay:panel'),
  schedule: (from, to) => ipcRenderer.invoke('overlay:schedule', from, to),
  saveNote: (text) => ipcRenderer.invoke('overlay:note', text),
};

contextBridge.exposeInMainWorld('overlay', api);
