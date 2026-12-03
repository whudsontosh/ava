// The companion page's bridge (window.companion): it only listens for what Ghostline is doing.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('companion', {
  onState(cb: (s: string) => void) {
    const fn = (_: unknown, s: string) => cb(s);
    ipcRenderer.on('companion:state', fn);
    ipcRenderer.send('companion:ready');
    return () => ipcRenderer.removeListener('companion:state', fn);
  },
});
