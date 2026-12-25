import { isDesktopRuntime } from "./desktopBridge";

// This is a package capability, not a choice of account or server.
export function isConnectedOnlyDesktop(): boolean {
  return globalThis.window?.noQuitLingoDesktop?.connectedOnly === true;
}

// Device-local catalog entries need the local backend. Explicit downloads
// belonging to a connected account use the native media store instead.
export function includeDeviceLocalAudiobooks(): boolean {
  return isDesktopRuntime() && !isConnectedOnlyDesktop();
}
