import { contextBridge, ipcRenderer } from "electron";
import type {
  CacheInvalidation,
  MediaInvalidation,
} from "@noquitlingo/shared/client-cache";
import type { ActivityProducerFrameV1 } from "@noquitlingo/shared/current-activity";
import type { LocalChange } from "@noquitlingo/shared/local-data";
import type {
  DesktopRendererLogPayload,
  DesktopDirectoryEntry,
  DesktopDirectoryPage,
  DesktopPathStat,
  DesktopTaskInput,
  DesktopTaskRecord,
  DesktopNotificationRequest,
  NativePathName,
  OpenDirectoryDialogRequest,
  OpenFileDialogRequest,
  PickFileDialogRequest,
  PickedFilePayload,
  ReadBinaryFilePayload,
  SaveFileDialogRequest,
  SaveFileToPathResult,
  SaveFileToPathRequest,
  DownloadPodcastEpisodeToPathRequest,
  CancelPodcastEpisodeDownloadToPathRequest,
  PodcastDownloadProgressPayload,
  StoreDesktopAudiobookDownloadRequest,
  DesktopAudiobookDownloadProgressPayload,
  DesktopAudiobookDownloadResult,
  CancelDesktopAudiobookDownloadRequest,
  DesktopAudiobookDownloadStorageRequest,
  DesktopAudiobookOwnerRequest,
  WriteTextFileRequest,
  EnsureLocalProfileRequest,
  DesktopLocalProfile,
  DesktopProfileStoreStatus,
  DesktopSettingsPatch,
  DesktopSettingsSnapshot,
  NoQuitLingoDesktopApi,
} from "../shared/ipc";
import { UPDATE_IPC_CHANNELS } from "../shared/ipc";
import { MAIN_IPC_CHANNELS as IPC_CHANNELS } from "../shared/mainIpcChannels";

const updates: NoQuitLingoDesktopApi["updates"] =
  process.isMainFrame &&
  location.protocol === "http:" &&
  process.argv.includes(`--noquitlingo-update-origin=${location.origin}`)
    ? {
        getState: () => ipcRenderer.invoke(UPDATE_IPC_CHANNELS.getState),
        onCheckRequested: (listener) => {
          const handler = () => listener();
          ipcRenderer.on(UPDATE_IPC_CHANNELS.requestCheck, handler);
          return () => {
            ipcRenderer.removeListener(
              UPDATE_IPC_CHANNELS.requestCheck,
              handler,
            );
          };
        },
        dispatch: (command) =>
          ipcRenderer.invoke(UPDATE_IPC_CHANNELS.dispatch, command),
        subscribe: (listener) => {
          const handler = (
            _event: Electron.IpcRendererEvent,
            state: import("@noquitlingo/shared/updates").UpdateState,
          ) => listener(state);
          ipcRenderer.on(UPDATE_IPC_CHANNELS.changed, handler);
          return () => {
            ipcRenderer.removeListener(UPDATE_IPC_CHANNELS.changed, handler);
          };
        },
      }
    : undefined;

function comic(action: string, ...args: unknown[]) {
  return ipcRenderer.invoke(IPC_CHANNELS.comicOcr, action, ...args);
}
const comicOcr: NoQuitLingoDesktopApi["comicOcr"] =
  process.isMainFrame &&
  (location.protocol === "http:" || location.protocol === "https:") &&
  process.argv.includes(`--noquitlingo-comic-ocr-origin=${location.origin}`)
    ? {
        setOwner: (scope) => comic("setOwner", scope),
        status: () => comic("status"),
        install: () => comic("install"),
        cancelInstall: () => comic("cancelInstall"),
        removeModel: () => comic("removeModel"),
        clearResults: (scope) => comic("clearResults", scope),
        read: (page) => comic("read", page),
        scan: (page, id, bytes) => comic("scan", page, id, bytes),
        cancel: (id) => comic("cancel", id),
        subscribe: (listener) => {
          const receive = (
            _event: Electron.IpcRendererEvent,
            status: Parameters<typeof listener>[0],
          ) => listener(status);
          ipcRenderer.on(IPC_CHANNELS.comicOcrProgress, receive);
          return () => {
            ipcRenderer.removeListener(IPC_CHANNELS.comicOcrProgress, receive);
          };
        },
      }
    : undefined;

function podcastDevice(action: string, ...args: unknown[]) {
  return ipcRenderer.invoke(IPC_CHANNELS.podcastDevice, action, ...args);
}

const podcastTranscription: NoQuitLingoDesktopApi["podcastTranscription"] =
  process.isMainFrame &&
  (location.protocol === "http:" || location.protocol === "https:") &&
  process.argv.includes(
    `--noquitlingo-podcast-device-origin=${location.origin}`,
  )
    ? {
        setOwner: (scope) => podcastDevice("setOwner", scope),
        models: () => podcastDevice("models"),
        devices: () => podcastDevice("devices"),
        install: (model) => podcastDevice("install", model),
        cancelInstall: (model) => podcastDevice("cancelInstall", model),
        removeModel: (model) => podcastDevice("removeModel", model),
        start: (job) => podcastDevice("start", job),
        cancel: (requestId) => podcastDevice("cancel", requestId),
        ready: (scope, ids) => podcastDevice("ready", scope, ids),
        read: (scope, id) => podcastDevice("read", scope, id),
        removeTranscript: (scope, id) =>
          podcastDevice("removeTranscript", scope, id),
        subscribe: (listener) => {
          const receive = (
            _event: Electron.IpcRendererEvent,
            progress: Parameters<typeof listener>[0],
          ) => listener(progress);
          ipcRenderer.on(IPC_CHANNELS.podcastDeviceProgress, receive);
          return () => {
            ipcRenderer.removeListener(
              IPC_CHANNELS.podcastDeviceProgress,
              receive,
            );
          };
        },
      }
    : undefined;

contextBridge.exposeInMainWorld("noQuitLingoDesktop", {
  ...(comicOcr ? { comicOcr } : {}),
  ...(podcastTranscription ? { podcastTranscription } : {}),
  ...(updates ? { updates } : {}),
  connectedOnly: process.argv.includes("--noquitlingo-connected-only"),
  bindBackend: process.isMainFrame
    ? (slot, origin) =>
        ipcRenderer.invoke(IPC_CHANNELS.bindBackend, slot, origin)
    : undefined,
  localDictionaries: {
    runtime: {
      available:
        process.argv?.includes("--noquitlingo-dictionary-runtime=1") === true,
      request: (request) =>
        ipcRenderer.invoke(IPC_CHANNELS.dictionaryRuntimeRequest, request),
      subscribe: (listener) => {
        const handler = (
          _event: Electron.IpcRendererEvent,
          value: import("@noquitlingo/shared/local-dictionaries").DictionaryRuntimeEvent,
        ) => listener(value);
        ipcRenderer.on(IPC_CHANNELS.dictionaryRuntimeEvent, handler);
        return () =>
          ipcRenderer.removeListener(
            IPC_CHANNELS.dictionaryRuntimeEvent,
            handler,
          );
      },
    },
    available:
      process.argv?.includes("--noquitlingo-linked-dictionaries=1") === true,
    request: (request) =>
      ipcRenderer.invoke(IPC_CHANNELS.localDictionariesRequest, request),
    subscribe: (listener) => {
      const handler = () => listener();
      ipcRenderer.on(IPC_CHANNELS.localDictionariesChanged, handler);
      return () =>
        ipcRenderer.removeListener(
          IPC_CHANNELS.localDictionariesChanged,
          handler,
        );
    },
  },
  mediaCache: {
    read: (scope, key) =>
      ipcRenderer.invoke(IPC_CHANNELS.mediaCacheRead, scope, key),
    commit: (entry, bytes, generation) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.mediaCacheCommit,
        entry,
        bytes,
        generation,
      ),
    revalidate: (entry, generation) =>
      ipcRenderer.invoke(IPC_CHANNELS.mediaCacheRevalidate, entry, generation),
    invalidate: (scope, key, reason) =>
      ipcRenderer.invoke(IPC_CHANNELS.mediaCacheInvalidate, scope, key, reason),
    subscribe: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        change: MediaInvalidation,
      ) => {
        // Main validates this fixed payload before publishing. Sandboxed preload
        // must not require workspace packages at runtime (only Electron is allowed).
        if (change && typeof change.scope === "string") listener(change);
      };
      ipcRenderer.on(IPC_CHANNELS.mediaCacheInvalidated, handler);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.mediaCacheInvalidated, handler);
      };
    },
    usage: (scope) => ipcRenderer.invoke(IPC_CHANNELS.mediaCacheUsage, scope),
    repair: () => ipcRenderer.invoke(IPC_CHANNELS.mediaCacheRepair),
  },
  localData: {
    admit: (scope) => ipcRenderer.invoke(IPC_CHANNELS.localDataAdmit, scope),
    generation: (scope) =>
      ipcRenderer.invoke(IPC_CHANNELS.localDataGeneration, scope),
    query: (scope, query) =>
      ipcRenderer.invoke(IPC_CHANNELS.localDataQuery, scope, query),
    checkpoint: (scope, id) =>
      ipcRenderer.invoke(IPC_CHANNELS.localDataCheckpoint, scope, id),
    checkpointIdPage: (scope, query) =>
      ipcRenderer.invoke(IPC_CHANNELS.localDataCheckpointIdPage, scope, query),
    apply: (scope, generation, batch) =>
      ipcRenderer.invoke(IPC_CHANNELS.localDataApply, scope, generation, batch),
    operations: (scope, limit) =>
      ipcRenderer.invoke(IPC_CHANNELS.localDataOperations, scope, limit),
    quarantine: (scope, id, state) =>
      ipcRenderer.invoke(IPC_CHANNELS.localDataQuarantine, scope, id, state),
    restrict: (scope) =>
      ipcRenderer.invoke(IPC_CHANNELS.localDataRestrict, scope),
    purge: (scope) => ipcRenderer.invoke(IPC_CHANNELS.localDataPurge, scope),
    subscribe: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        change: LocalChange,
      ) => {
        if (
          change &&
          typeof change.scope === "string" &&
          Number.isSafeInteger(change.generation)
        )
          listener(change);
      };
      ipcRenderer.on(IPC_CHANNELS.localDataChanged, handler);
      return () =>
        ipcRenderer.removeListener(IPC_CHANNELS.localDataChanged, handler);
    },
  },
  clientCache: {
    read: (scope, key, options) =>
      ipcRenderer.invoke(IPC_CHANNELS.clientCacheRead, scope, key, options),
    commit: (entry, generation) =>
      ipcRenderer.invoke(IPC_CHANNELS.clientCacheCommit, entry, generation),
    invalidate: (scope, domains, reason, mode) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.clientCacheInvalidate,
        scope,
        domains,
        reason,
        ...(mode ? [mode] : []),
      ),
    usage: (scope, domains) =>
      ipcRenderer.invoke(IPC_CHANNELS.clientCacheUsage, scope, domains),
    subscribe: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        change: CacheInvalidation,
      ) => {
        if (change && typeof change.scope === "string") listener(change);
      };
      ipcRenderer.on(IPC_CHANNELS.clientCacheInvalidated, handler);
      return () =>
        ipcRenderer.removeListener(
          IPC_CHANNELS.clientCacheInvalidated,
          handler,
        );
    },
  },
  platform: process.platform,
  createLocalRecoveryArchive: () =>
    ipcRenderer.invoke(IPC_CHANNELS.createLocalRecoveryArchive),
  restoreLocalRecoveryArchive: () =>
    ipcRenderer.invoke(IPC_CHANNELS.restoreLocalRecoveryArchive),
  retryLoad: () => {
    ipcRenderer.send(IPC_CHANNELS.retryLoad);
  },
  writeRendererLog: async (payload: DesktopRendererLogPayload) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.writeRendererLog,
      payload,
    );
    return Boolean(result);
  },
  openLogDir: async () => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.openLogDir);
    return result as string;
  },
  openExternal: async (url: string) => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.openExternal, url);
    return Boolean(result);
  },
  getRuntimeInfo: async () => {
    const info = await ipcRenderer.invoke(IPC_CHANNELS.getRuntimeInfo);
    return info;
  },
  profileStoreGetStatus: async () => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.profileStoreGetStatus);
    return result as DesktopProfileStoreStatus;
  },
  getLocalProfile: async () => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.localProfileGet);
    if (!result || typeof result !== "object") {
      return null;
    }
    return result as DesktopLocalProfile;
  },
  ensureLocalProfile: async (request?: EnsureLocalProfileRequest) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.localProfileEnsure,
      request,
    );
    if (!result || typeof result !== "object") {
      return null;
    }
    return result as DesktopLocalProfile;
  },
  upsertTask: async (task: DesktopTaskInput) => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.upsertTask, task);
    return Boolean(result);
  },
  removeTask: async (taskId: string) => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.removeTask, taskId);
    return Boolean(result);
  },
  listTasks: async () => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.listTasks);
    if (!Array.isArray(result)) {
      return [] as DesktopTaskRecord[];
    }
    return result as DesktopTaskRecord[];
  },
  clearTasks: async () => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.clearTasks);
    return Boolean(result);
  },
  openFileDialog: async (request?: OpenFileDialogRequest) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.openFileDialog,
      request,
    );
    return Array.isArray(result) ? (result as string[]) : [];
  },
  pickFileFromDialog: async (request?: PickFileDialogRequest) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.pickFileFromDialog,
      request,
    );
    if (!result || typeof result !== "object") {
      return null;
    }
    return result as PickedFilePayload;
  },
  saveFileToDialog: async (request: SaveFileDialogRequest) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.saveFileToDialog,
      request,
    );
    return Boolean(result);
  },
  saveFileToPath: async (request: SaveFileToPathRequest) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.saveFileToPath,
      request,
    );
    if (!result || typeof result !== "object") {
      return {
        ok: false,
        errorCode: "write_failed",
      } satisfies SaveFileToPathResult;
    }
    return result as SaveFileToPathResult;
  },
  downloadPodcastEpisodeToPath: async (
    request: DownloadPodcastEpisodeToPathRequest,
    onProgress?: (payload: PodcastDownloadProgressPayload) => void,
  ) => {
    const progressHandler = (
      _event: Electron.IpcRendererEvent,
      payload: unknown,
    ) => {
      if (!onProgress || !payload || typeof payload !== "object") {
        return;
      }
      const progress = payload as PodcastDownloadProgressPayload;
      if (progress.transferId === request.transferId) {
        onProgress(progress);
      }
    };

    ipcRenderer.on(IPC_CHANNELS.podcastDownloadProgress, progressHandler);
    try {
      const result = await ipcRenderer.invoke(
        IPC_CHANNELS.downloadPodcastEpisodeToPath,
        request,
      );
      if (!result || typeof result !== "object") {
        return {
          ok: false,
          errorCode: "write_failed",
        } satisfies SaveFileToPathResult;
      }
      return result as SaveFileToPathResult;
    } finally {
      ipcRenderer.removeListener(
        IPC_CHANNELS.podcastDownloadProgress,
        progressHandler,
      );
    }
  },
  cancelPodcastEpisodeDownloadToPath: async (
    request: CancelPodcastEpisodeDownloadToPathRequest,
  ) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.cancelPodcastEpisodeDownloadToPath,
      request,
    );
    return Boolean(result);
  },
  storeAudiobookDownload: async (
    request: StoreDesktopAudiobookDownloadRequest,
    onProgress?: (payload: DesktopAudiobookDownloadProgressPayload) => void,
  ) => {
    const progressHandler = (
      _event: Electron.IpcRendererEvent,
      payload: unknown,
    ) => {
      if (!onProgress || !payload || typeof payload !== "object") return;
      const progress = payload as DesktopAudiobookDownloadProgressPayload;
      if (progress.transferId === request.transferId) onProgress(progress);
    };
    ipcRenderer.on(IPC_CHANNELS.audiobookDownloadProgress, progressHandler);
    try {
      const result = await ipcRenderer.invoke(
        IPC_CHANNELS.audiobookDownloadStore,
        request,
      );
      if (!result || typeof result !== "object") {
        return {
          ok: false,
          errorCode: "write_failed",
        } satisfies DesktopAudiobookDownloadResult;
      }
      return result as DesktopAudiobookDownloadResult;
    } finally {
      ipcRenderer.removeListener(
        IPC_CHANNELS.audiobookDownloadProgress,
        progressHandler,
      );
    }
  },
  cancelAudiobookDownload: async (
    request: CancelDesktopAudiobookDownloadRequest,
  ) =>
    Boolean(
      await ipcRenderer.invoke(IPC_CHANNELS.audiobookDownloadCancel, request),
    ),
  removeAudiobookDownload: async (
    request: DesktopAudiobookDownloadStorageRequest,
  ) =>
    Boolean(
      await ipcRenderer.invoke(IPC_CHANNELS.audiobookDownloadRemove, request),
    ),
  hasAudiobookDownload: async (
    request: DesktopAudiobookDownloadStorageRequest,
  ) =>
    Boolean(
      await ipcRenderer.invoke(IPC_CHANNELS.audiobookDownloadExists, request),
    ),
  admitAudiobookDownloadOwner: async (request: DesktopAudiobookOwnerRequest) =>
    Boolean(
      await ipcRenderer.invoke(
        IPC_CHANNELS.audiobookDownloadAdmitOwner,
        request,
      ),
    ),
  purgeAudiobookDownloadOwner: (request: DesktopAudiobookOwnerRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.audiobookDownloadPurgeOwner, request),
  revokeAudiobookDownloadOwner: async (request: DesktopAudiobookOwnerRequest) =>
    Boolean(
      await ipcRenderer.invoke(
        IPC_CHANNELS.audiobookDownloadRevokeOwner,
        request,
      ),
    ),
  getSettingsSnapshot: async () => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.getSettingsSnapshot);
    if (!result || typeof result !== "object") {
      return null;
    }
    return result as DesktopSettingsSnapshot;
  },
  patchSettingsSnapshot: async (patch: DesktopSettingsPatch) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.patchSettingsSnapshot,
      patch,
    );
    if (!result || typeof result !== "object") {
      return null;
    }
    return result as DesktopSettingsSnapshot;
  },
  saveSettingsSnapshot: async (settings: Record<string, unknown>) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.patchSettingsSnapshot,
      settings,
    );
    return Boolean(result && typeof result === "object");
  },
  exportDiagnosticsBundle: async () => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.exportDiagnosticsBundle,
    );
    return typeof result === "string" ? result : null;
  },
  openDirectoryDialog: async (request?: OpenDirectoryDialogRequest) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.openDirectoryDialog,
      request,
    );
    return typeof result === "string" ? result : null;
  },
  readClipboardText: async () => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.readClipboardText);
    return typeof result === "string" ? result : "";
  },
  writeClipboardText: async (value: string) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.writeClipboardText,
      value,
    );
    return Boolean(result);
  },
  showNotification: async (request: DesktopNotificationRequest) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.showNotification,
      request,
    );
    return Boolean(result);
  },
  getSystemPath: async (name: NativePathName) => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.getSystemPath, name);
    return typeof result === "string" ? result : null;
  },
  readTextFile: async (filePath: string) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.readTextFile,
      filePath,
    );
    return typeof result === "string" ? result : null;
  },
  readBinaryFile: async (filePath: string) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.readBinaryFile,
      filePath,
    );
    if (!result || typeof result !== "object") {
      return null;
    }
    return result as ReadBinaryFilePayload;
  },
  onPodcastMediaFailure: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (!payload || typeof payload !== "object") return;
      const failure = payload as { mediaUrl?: unknown; errorCode?: unknown };
      if (
        typeof failure.mediaUrl === "string" &&
        failure.errorCode === "insecure_audio_source"
      )
        listener({ mediaUrl: failure.mediaUrl, errorCode: failure.errorCode });
    };
    ipcRenderer.on(IPC_CHANNELS.podcastMediaFailure, handler);
    return () =>
      ipcRenderer.removeListener(IPC_CHANNELS.podcastMediaFailure, handler);
  },
  createPodcastMediaUrl: (url: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.createPodcastMediaUrl, url),
  releasePodcastMediaUrl: (url: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.releasePodcastMediaUrl, url),
  createLocalMediaUrl: async (filePath: string) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.createLocalMediaUrl,
      filePath,
    );
    return typeof result === "string" ? result : null;
  },
  writeTextFile: async (request: WriteTextFileRequest) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.writeTextFile,
      request,
    );
    return Boolean(result);
  },
  deletePath: async (filePath: string) => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.deletePath, filePath);
    return Boolean(result);
  },
  pathExists: async (filePath: string) => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.pathExists, filePath);
    return Boolean(result);
  },
  statPath: async (filePath: string) => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.statPath, filePath);
    if (!result || typeof result !== "object") {
      return null;
    }
    return result as DesktopPathStat;
  },
  listDirectory: async (directoryPath: string) => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.listDirectory,
      directoryPath,
    );
    if (!Array.isArray(result)) {
      return [] as DesktopDirectoryEntry[];
    }
    return result as DesktopDirectoryEntry[];
  },
  listDirectoryPage: async (
    directoryPath: string,
    after?: string,
  ): Promise<DesktopDirectoryPage> => {
    const unavailable: DesktopDirectoryPage = {
      status: "unavailable",
      entries: [],
      nextCursor: null,
    };
    try {
      const result = await ipcRenderer.invoke(
        IPC_CHANNELS.listDirectoryPage,
        directoryPath,
        after,
      );
      if (
        !result ||
        typeof result !== "object" ||
        !Array.isArray(result.entries) ||
        result.entries.length > 2000 ||
        !result.entries.every(
          (entry: DesktopDirectoryEntry) =>
            entry &&
            typeof entry.name === "string" &&
            entry.name.length > 0 &&
            entry.name.length <= 255 &&
            entry.name !== "." &&
            entry.name !== ".." &&
            !/[\\/\0]/.test(entry.name) &&
            typeof entry.path === "string" &&
            entry.path.length > 0 &&
            typeof entry.isDirectory === "boolean" &&
            Number.isSafeInteger(entry.size) &&
            entry.size >= 0 &&
            Number.isFinite(entry.mtimeMs),
        ) ||
        !(
          (result.status === "complete" && result.nextCursor === null) ||
          (result.status === "unavailable" &&
            result.nextCursor === null &&
            result.entries.length === 0) ||
          (result.status === "partial" &&
            typeof result.nextCursor === "string" &&
            result.nextCursor.length > 0 &&
            result.nextCursor.length <= 255 &&
            result.nextCursor !== "." &&
            result.nextCursor !== ".." &&
            !/[\\/\0]/.test(result.nextCursor))
        )
      )
        return unavailable;
      return result as DesktopDirectoryPage;
    } catch {
      return unavailable;
    }
  },
  minimizeWindow: async () => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.windowMinimize);
    return Boolean(result);
  },
  toggleMaximizeWindow: async () => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.windowToggleMaximize);
    return Boolean(result);
  },
  closeWindow: async () => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.windowClose);
    return Boolean(result);
  },
  setNativeTheme: async (theme) => {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.setNativeTheme, theme);
    return Boolean(result);
  },
  getActivityCaptureEnabled: async () => {
    const result = await ipcRenderer.invoke(
      IPC_CHANNELS.activityCaptureGetEnabled,
    );
    return result === true;
  },
  publishActivityFrame: (frame: ActivityProducerFrameV1) => {
    ipcRenderer.send(IPC_CHANNELS.activityPublishFrame, frame);
  },
  subscribeActivityCaptureEnabled: (listener: (enabled: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, enabled: unknown) => {
      listener(enabled === true);
    };
    ipcRenderer.on(IPC_CHANNELS.activityCaptureEnabledChanged, handler);
    return () => {
      ipcRenderer.removeListener(
        IPC_CHANNELS.activityCaptureEnabledChanged,
        handler,
      );
    };
  },
} satisfies NoQuitLingoDesktopApi);
