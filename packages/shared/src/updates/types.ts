import type { components } from "@noquitlingo/api";

type Schemas = components["schemas"];
export type UpdateCheckRequest = Schemas["UpdateCheckRequest"];
export type UpdateCheckResponse = Schemas["UpdateCheckResponse"];
export type UpdateOffer = Schemas["UpdateOffer"];
export type UpdateChannel = UpdateCheckResponse["channel"];
export type UpdateContext = {
  deployment: "hosted" | "self_hosted" | "local";
  backend_version: string | null;
  minimum_client_version: string | null;
};

export type UpdatePreferences = {
  automatic: boolean;
  channel: UpdateChannel;
  lastCheck: number;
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
    | "installing"
    | "current"
    | "error";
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

export type UpdateControllerOptions = {
  target: Pick<
    UpdateCheckRequest,
    | "platform"
    | "arch"
    | "distribution"
    | "installed_version"
    | "installed_build"
    | "minimum_server_version"
  >;
  preferences: unknown;
  savePreferences: (preferences: UpdatePreferences) => void | Promise<void>;
  install: (
    offer: UpdateOffer,
    signal: AbortSignal,
    installing: () => void,
  ) => Promise<void>;
  check: (
    input: UpdateCheckRequest,
    signal: AbortSignal,
  ) => Promise<UpdateCheckResponse>;
};
