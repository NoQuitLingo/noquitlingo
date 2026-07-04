import { apiGet } from "./auth";
import type { DesktopLocalBackupPayload } from "../utils/desktopBridge";

export type DesktopLocalRuntimeResponse = {
  content_root: string;
};

export async function getDesktopLocalBackupPayloadFromApi(): Promise<DesktopLocalBackupPayload> {
  return apiGet("/api/desktop-local/backup") as Promise<DesktopLocalBackupPayload>;
}

export async function getDesktopLocalRuntimeFromApi(): Promise<DesktopLocalRuntimeResponse> {
  return apiGet("/api/desktop-local/runtime") as Promise<DesktopLocalRuntimeResponse>;
}
