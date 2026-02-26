import type { RuntimeInfo } from "../shared/ipc";

type NceDesktopApi = {
  platform: NodeJS.Platform;
  retryLoad: () => void;
  openLogDir: () => Promise<string>;
  openExternal: (url: string) => Promise<boolean>;
  getRuntimeInfo: () => Promise<RuntimeInfo>;
};

declare global {
  interface Window {
    nceDesktop?: NceDesktopApi;
  }
}

export {};
