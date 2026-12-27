import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";
import type {
  UpdateCheckRequest,
  UpdateCheckResponse,
  UpdateOffer,
} from "@noquitlingo/shared/updates";

// Update discovery stays pinned even when sign-in uses a self-hosted server.
export const OFFICIAL_UPDATE_ORIGIN = "https://api.noquitlingo.net";

export type InstalledApk = { version: string; build: number };

interface ApkUpdatesModule {
  installation(): Promise<InstalledApk | null>;
  download(
    id: number,
    version: string,
    build: number,
    size: number,
    sha256: string,
    primary: string,
    mirror: string,
  ): Promise<void>;
  install(id: number): Promise<void>;
  cancel(id: number): Promise<void>;
}

const native =
  Platform.OS === "android" &&
  process.env.EXPO_PUBLIC_OFFICIAL_APK_UPDATES === "true" &&
  !__DEV__
    ? requireOptionalNativeModule<ApkUpdatesModule>("NoQuitLingoApkUpdates")
    : null;

export function readInstalledApk() {
  return native?.installation();
}

// RN's global XHR-backed fetch can follow redirects. Expo's Android transport
// disables both redirects and its cookie jar for this anonymous request.
export async function checkApkUpdate(
  input: UpdateCheckRequest,
  signal: AbortSignal,
): Promise<UpdateCheckResponse> {
  const { fetch } = await import("expo/fetch");
  const url = `${OFFICIAL_UPDATE_ORIGIN}/api/updates/check`;
  const response = await fetch(url, {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
    body: JSON.stringify(input),
    signal,
  });
  if (!response.ok || response.redirected || response.url !== url) {
    throw new Error("APK update check failed");
  }
  return response.json();
}

let nextAttempt = 0;

export async function installApk(
  offer: UpdateOffer,
  signal: AbortSignal,
  installing: () => void,
  canInstall: () => boolean,
) {
  if (!native || !offer.build) throw new Error("APK installation unavailable");
  if (signal.aborted || !canInstall()) return;
  const id = ++nextAttempt;
  const cancel = () => void native.cancel(id).catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const { size, sha256, url, fallback_url } = offer.installer;
    await native.download(
      id,
      offer.version,
      offer.build,
      size,
      sha256,
      url,
      fallback_url,
    );
    if (signal.aborted || !canInstall()) return;
    installing();
    await native.install(id);
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}
