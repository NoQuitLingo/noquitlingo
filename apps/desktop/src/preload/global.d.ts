import type {
  NoQuitLingoContextInspectorApi,
  NoQuitLingoDesktopApi,
} from "../shared/ipc";

declare global {
  interface Window {
    noQuitLingoDesktop?: NoQuitLingoDesktopApi;
    noQuitLingoContextInspector?: NoQuitLingoContextInspectorApi;
  }
}

export {};
