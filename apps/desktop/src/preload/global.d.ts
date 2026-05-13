import type { LumoraDesktopApi } from "../shared/ipc";

declare global {
  interface Window {
    lumoraDesktop?: LumoraDesktopApi;
  }
}

export {};
