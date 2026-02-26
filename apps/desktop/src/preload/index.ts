import { contextBridge } from "electron";

contextBridge.exposeInMainWorld("nceDesktop", {
  platform: process.platform,
});
