import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";
import type {
  AndroidApkAbi,
  AuthorizeUpdateInstall,
  UpdateOffer,
} from "@noquitlingo/shared/updates";

export type InstalledApk = {
  version: string;
  build: number;
  arch: AndroidApkAbi;
};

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

let nextAttempt = 0;

export async function installApk(
  offer: UpdateOffer,
  signal: AbortSignal,
  authorize: AuthorizeUpdateInstall,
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
    const installing = await authorize();
    if (signal.aborted || !canInstall()) return;
    installing();
    await native.install(id);
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}
