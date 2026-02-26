import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("nceDesktop", {
  platform: process.platform,
  retryLoad: () => {
    ipcRenderer.send("desktop:retry-load");
  },
  openLogDir: async () => {
    const result = await ipcRenderer.invoke("desktop:open-log-dir");
    return result as string;
  },
});
