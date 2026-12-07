// The Home window's bridge (window.home).
import { contextBridge, ipcRenderer } from 'electron';
import type { HomeApi } from '../shared/api';

const api: HomeApi = {
  data: () => ipcRenderer.invoke('home:data'),
  action: (id) => ipcRenderer.invoke('home:action', id),
  setCity: (city) => ipcRenderer.invoke('home:city', city),
  sync: () => ipcRenderer.send('home:sync'),
  refreshWeather: () => ipcRenderer.send('home:weather'),
  onChanged: (cb) => { const fn = () => cb(); ipcRenderer.on('home:changed', fn); return () => { ipcRenderer.removeListener('home:changed', fn); }; },
  close: () => ipcRenderer.send('home:close'),
  minimize: () => ipcRenderer.send('home:min'),
  toggleMaximize: () => ipcRenderer.send('home:max'),
};
contextBridge.exposeInMainWorld('home', api);
