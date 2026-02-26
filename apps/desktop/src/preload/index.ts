import { contextBridge, ipcRenderer } from "electron";
import { IPC_CHANNELS } from "../shared/ipc";

contextBridge.exposeInMainWorld("nceDesktop", {
  platform: process.platform,
  retryLoad: () => {
    ipcRenderer.send(IPC_CHANNELS.retryLoad);
  },
  openLogDir: async () => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.openLogDir);
    return result as string;
  },
  openExternal: async (url: string) => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.openExternal, url);
    return Boolean(result);
  },
  getRuntimeInfo: async () => {
    const info = await ipcRenderer.invoke(IPC_CHANNELS.getRuntimeInfo);
    return info;
  },
});
