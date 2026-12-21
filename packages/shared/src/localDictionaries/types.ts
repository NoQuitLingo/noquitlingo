import type { DictionaryResourceAssignment } from "./resources";
import type {
  DictionaryPresentationRequest,
  DictionaryPresentationData,
} from "./presentation/types";
/** Client-only contracts. Paths, content URIs and native record offsets stay host-side. */
export type LocalDictionaryErrorCode =
  | "invalid-request"
  | "cancelled"
  | "limit-exceeded"
  | "permission-required"
  | "missing"
  | "unsupported"
  | "read-failed"
  | "invalid-dictionary"
  | "source-changed"
  | "resource-missing"
  | "ambiguous-resource"
  | "redirect-cycle"
  | "redirect-limit"
  | "redirect-missing"
  | "worker-failed";
export type DeviceSourceState =
  | "ready"
  | "preparing"
  | "missing"
  | "permission-required"
  | "unsupported"
  | "error";
export type DictionaryThemeMode = "app" | "dictionary";
export type DictionarySourceRef =
  | { origin: "device"; installationId: string }
  | { origin: "remote"; backendScope: string; sourceId: string };
export type DeviceSource = {
  headwordLanguage?: string;
  installationId: string;
  folderId: string;
  title: string;
  enabled: boolean;
  order: number;
  revision: string;
  status: DeviceSourceState;
  warnings: string[];
  code?: LocalDictionaryErrorCode;
  contentBytes: string;
  indexBytes: string;
  themeMode: DictionaryThemeMode;
  resourcesConfigured?: boolean;
  resourceGrantRevision?: string;
};
export type DeviceFolder = {
  folderId: string;
  label: string;
  status: "ready" | "permission-required" | "missing";
  lastScan?: number;
};
export type CatalogOperation = {
  requestId: string;
  folderId?: string;
  phase:
    "scanning" | "checking" | "preparing" | "complete" | "cancelled" | "failed";
  partial: boolean;
};
export type DeviceCatalog = {
  supported: boolean;
  qualified: false;
  folders: DeviceFolder[];
  sources: DeviceSource[];
  operation?: CatalogOperation;
};
export type DictionaryDocumentRef = { documentId: string; headword: string };
export type DictionaryHtmlBody = {
  kind: "html";
  /** Exact successful local query, retained by the composed reader for paging. */
  lookupQuery?: string;
  documents: DictionaryDocumentRef[];
  nextOffset?: number;
  total: number;
};
export type DeviceLookupResult =
  | {
      source: { origin: "device"; installationId: string };
      status: "found";
      revision: string;
      body: DictionaryHtmlBody;
    }
  | {
      source: { origin: "device"; installationId: string };
      status: "not-found";
      revision: string;
    }
  | {
      source: { origin: "device"; installationId: string };
      status: "unavailable" | "error";
      code: LocalDictionaryErrorCode;
      revision: string;
    };
export type DeviceDocument = {
  installationId: string;
  revision: string;
  documentId: string;
  headword: string;
  text: string;
  stylesheets: string[];
};
export type DeviceResourceConfiguration = {
  installationId: string;
  grantRevision: string;
  assignments: DictionaryResourceAssignment[];
  /** Setup defaults only. Resource access still requires explicit Save. */
  suggestedAssignments?: DictionaryResourceAssignment[];
  directory: string;
  entries: DictionaryResourceAssignment[];
  nextOffset?: number;
};
export type LocalDictionaryRequest =
  | { operation: "catalog" }
  | { operation: "link"; requestId: string }
  | { operation: "refresh" | "reconnect"; folderId: string; requestId: string }
  | { operation: "cancel"; requestId: string }
  | { operation: "unlink"; folderId: string }
  | { operation: "enabled"; installationId: string; enabled: boolean }
  | { operation: "order"; installationIds: string[] }
  | {
      operation: "theme";
      installationId: string;
      themeMode: DictionaryThemeMode;
    }
  | { operation: "rebuild"; installationId: string; requestId: string }
  | {
      operation: "resources-list";
      installationId: string;
      directory: string;
      offset: number;
      requestId: string;
    }
  | {
      operation: "resources-assign";
      installationId: string;
      grantRevision: string;
      assignments: DictionaryResourceAssignment[];
      requestId: string;
    }
  | {
      operation: "lookup";
      installationId: string;
      query: string;
      offset: number;
      requestId: string;
    }
  | {
      operation: "document";
      installationId: string;
      revision: string;
      documentId: string;
      requestId: string;
    }
  | { operation: "retire" }
  | DictionaryPresentationRequest;
export type LocalDictionaryResponse =
  | {
      status: "ok";
      data:
        | DeviceCatalog
        | DeviceLookupResult
        | DeviceDocument
        | DeviceResourceConfiguration
        | DictionaryPresentationData
        | null;
    }
  | { status: "error"; code: LocalDictionaryErrorCode };
export interface LocalDictionaryPort {
  /** Static native-shell capability; host still validates every operation. */
  available?: boolean;
  /** Independently gated native publisher host; absent on basic-only platforms. */
  runtime?: import("./runtime").DictionaryRuntimePort;
  request(request: LocalDictionaryRequest): Promise<LocalDictionaryResponse>;
  subscribe(listener: () => void): () => void;
}
export const LOCAL_DICTIONARY_LIMITS = Object.freeze({
  folders: 8,
  sources: 32,
  depth: 8,
  scanItems: 20_000,
  files: 10_000,
  pageSize: 8,
  // Native wire capacity, independent of the standalone 2,000-scalar policy.
  queryBytes: 8 * 1024,
  documentBytes: 2 * 1024 * 1024,
  resourceBytes: 8 * 1024 * 1024,
  cssBytes: 256 * 1024,
  jobs: 8,
  presentations: 1,
  documentRefs: 128,
  sourceIndexBytes: 512 * 1024 * 1024,
  diskIndexBytes: 2 * 1024 * 1024 * 1024,
});
