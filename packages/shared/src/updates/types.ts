// The release service is independent of the learning server's OpenAPI schema.
export type UpdateChannel = "stable" | "preview";
export type AndroidApkAbi = "arm64-v8a" | "armeabi-v7a" | "x86_64";
export type UpdateTarget =
  | { platform: "windows"; arch: "x64"; distribution: "nsis" }
  | { platform: "macos"; arch: "arm64"; distribution: "zip" }
  | { platform: "linux"; arch: "x64"; distribution: "deb" }
  | { platform: "android"; arch: AndroidApkAbi; distribution: "apk" };

type Installation = UpdateTarget & {
  installed_version: string;
  installed_build?: number | null;
  minimum_server_version?: string | null;
};

export type UpdateCheckRequest = Installation & {
  channel?: UpdateChannel | null;
  deployment: UpdateContext["deployment"];
  backend_version?: string | null;
  minimum_client_version?: string | null;
};

type UpdateFile = {
  name: string;
  size: number;
  sha256: string;
  sha512: string;
};

type Release<File> = {
  version: string;
  build: number | null;
  channel: UpdateChannel;
  minimum_server_version: string | null;
  installer: File;
  assets: File[];
};

export type UpdateOffer = Release<
  UpdateFile & { url: string; fallback_url: string }
>;

type Highlights = Record<string, string[]>;

export type UpdateManifest = UpdateTarget &
  Release<UpdateFile> & {
    commit: string;
    highlights: Highlights;
  };

export type UpdateCheckResponse = {
  channel: UpdateChannel;
  enabled_channels: UpdateChannel[];
  status:
    | "available"
    | "up_to_date"
    | "server_too_old"
    | "client_too_old"
    | "unknown";
  mandatory: boolean;
  latest_version: string | null;
  latest_minimum_server_version: string | null;
  recommended: UpdateOffer | null;
  proof: { payload: string; signature: string } | null;
  notes: { version: string; highlights: Highlights }[];
};

export type UpdateContext = {
  deployment: "hosted" | "self_hosted" | "local";
  backend_version: string | null;
  minimum_client_version: string | null;
};

export type UpdatePreferences = {
  automatic: boolean;
  channel: UpdateChannel;
  lastCheck: number;
  highestRevision: number;
  laterVersion: string | null;
  laterUntil: number;
};

/** Public UI snapshot. URLs, hashes and native paths never cross the desktop bridge. */
export type UpdateState = {
  automatic: boolean;
  channel: UpdateChannel;
  channels: UpdateChannel[];
  phase:
    | "idle"
    | "checking"
    | "available"
    | "downloading"
    | "verifying"
    | "installing"
    | "restarting"
    | "unpublished"
    | "current"
    | "error";
  issue?: "limited" | "network" | "unavailable" | "install" | "preferences";
  retryAt?: number;
  compatibility: "compatible" | "unknown" | "server_too_old" | "client_too_old";
  version: string | null;
  mandatory: boolean;
  prompt: boolean;
  notes: UpdateCheckResponse["notes"];
  latestVersion: string | null;
  latestMinimumServerVersion: string | null;
};

export type UpdateCommand =
  | { type: "startup"; context: UpdateContext }
  | { type: "context"; context: UpdateContext }
  | { type: "automatic"; enabled: boolean }
  | { type: "channel"; channel: UpdateChannel }
  | { type: "check" }
  | { type: "later"; version: string }
  | { type: "install"; version: string };

export type UpdateController = {
  getState(): UpdateState;
  dispatch(command: UpdateCommand): Promise<UpdateState>;
  subscribe(listener: (state: UpdateState) => void): () => void;
  dispose(): void;
};

/** Call after staging. Returns the synchronous guard for native handoff. */
export type AuthorizeUpdateInstall = () => Promise<() => void>;

export type UpdateControllerOptions = {
  target: Installation;
  preferences: unknown;
  savePreferences: (preferences: UpdatePreferences) => void | Promise<void>;
  install: (
    offer: UpdateOffer,
    signal: AbortSignal,
    authorize: AuthorizeUpdateInstall,
    progress: (phase: "verifying" | "restarting") => void,
  ) => Promise<void>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
};
