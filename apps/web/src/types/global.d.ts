/// <reference types="vite/client" />

import type { DesktopApi } from "../utils/desktopBridge";

declare global {
  interface ImportMetaEnv {
    readonly VITE_API_BASE_URL?: string;
    readonly VITE_WS_URL?: string;
    readonly VITE_LUMORALINGO_CLOUD_API_ORIGIN?: string;
    readonly VITE_OFFICIAL_CLOUD_API_ORIGIN?: string;
  }

  interface ImportMeta {
    readonly env: ImportMetaEnv;
  }

  interface Window {
    __LUMORALINGO_DEBUG__?: boolean;
    ReactNativeWebView?: { postMessage: (message: string) => void };
    __noQuitLingoNativePdfBootstrap?: unknown;
    noQuitLingoDesktop?: DesktopApi;
  }
}

declare module "*.svg" {
  const content: string;
  export default content;
}

declare module "*.png" {
  const content: string;
  export default content;
}

declare module "*.jpg" {
  const content: string;
  export default content;
}

declare module "*.jpeg" {
  const content: string;
  export default content;
}

declare module "*.webp" {
  const content: string;
  export default content;
}

declare module "*.css" {
  const classes: Record<string, string>;
  export default classes;
}

export {};
