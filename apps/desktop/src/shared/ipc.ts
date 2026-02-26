export const IPC_CHANNELS = {
  retryLoad: "desktop:retry-load",
  openLogDir: "desktop:open-log-dir",
  openExternal: "desktop:open-external",
  getRuntimeInfo: "desktop:get-runtime-info",
} as const;

export type RuntimeInfo = {
  platform: NodeJS.Platform;
  appVersion: string;
  backendMode: string;
  appUrl: string;
  logPath: string;
};
