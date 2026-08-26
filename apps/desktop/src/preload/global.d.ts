import type {
  LumoraContextInspectorApi,
  LumoraDesktopApi,
} from "../shared/ipc";

declare global {
  interface Window {
    lumoraDesktop?: LumoraDesktopApi;
    lumoraContextInspector?: LumoraContextInspectorApi;
  }
}

export {};
