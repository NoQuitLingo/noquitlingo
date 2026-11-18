import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  type OpenDialogOptions,
} from "electron";
import {
  existsSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import {
  mkdir as mkdirAsync,
  open as openAsync,
  readdir as readdirAsync,
  readFile as readFileAsync,
  stat as statAsync,
  unlink as unlinkAsync,
  writeFile as writeFileAsync,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import {
  IPC_CHANNELS,
  type DesktopDirectoryPage,
  type SaveFileToPathResult,
} from "../shared/ipc";
import { createDesktopLocalMediaUrl } from "./localMediaProtocol";
import {
  resolveUniqueFilePath,
  sanitizeCancelPodcastEpisodeDownloadToPathRequest,
  sanitizeDownloadPodcastEpisodeToPathRequest,
  sanitizeOpenDirectoryDialogRequest,
  sanitizeOpenFileDialogRequest,
  sanitizePickFileDialogRequest,
  sanitizeSaveFileDialogRequest,
  sanitizeSaveFileToPathRequest,
  sanitizeWriteTextFileRequest,
} from "./fileDialogUtils";
import { isValidNativePathName } from "./pathSecurity";
import { fetchPodcastDownload } from "./podcastDownloadTransport";
import { AudiobookPublisherError } from "./audiobookPublisherTransport";

const MAX_READ_FILE_BYTES = 100 * 1024 * 1024;
const MAX_LIST_DIRECTORY_ENTRIES = 2000;

async function isReadableFileWithinSize(filePath: string): Promise<boolean> {
  if (!filePath || !existsSync(filePath)) {
    return false;
  }

  try {
    const stats = await statAsync(filePath);
    return stats.isFile() && stats.size <= MAX_READ_FILE_BYTES;
  } catch {
    return false;
  }
}

async function isDesktopReadableFileAllowed(
  filePath: string,
  isDesktopPathAllowed: (targetPath: string) => boolean,
): Promise<boolean> {
  if (!filePath || !isDesktopPathAllowed(filePath) || !existsSync(filePath)) {
    return false;
  }

  return isReadableFileWithinSize(filePath);
}

interface RegisterFileSystemIpcHandlersOptions {
  getMainWindow: () => BrowserWindow | null;
  getBackendBaseUrl: () => string;
  assertTrustedIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
  isDesktopPathAllowed: (targetPath: string) => boolean;
  logDesktop: (message: string) => void;
}

export function registerFileSystemIpcHandlers({
  getMainWindow,
  getBackendBaseUrl,
  assertTrustedIpcSender,
  isDesktopPathAllowed,
  logDesktop,
}: RegisterFileSystemIpcHandlersOptions): void {
  const activePodcastDownloads = new Map<
    string,
    { controller: AbortController; sender: IpcMainInvokeEvent["sender"] }
  >();

  ipcMain.handle(
    IPC_CHANNELS.openFileDialog,
    async (_event, rawRequest: unknown) => {
      assertTrustedIpcSender(_event, IPC_CHANNELS.openFileDialog);
      const request = sanitizeOpenFileDialogRequest(rawRequest);
      const properties: OpenDialogOptions["properties"] = ["openFile"];
      if (request.multiSelections) {
        properties.push("multiSelections");
      }

      const options: OpenDialogOptions = {
        title: request.title,
        defaultPath: request.defaultPath,
        filters: request.filters,
        properties,
      };

      const mainWindow = getMainWindow();
      const result = mainWindow
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);

      return result.canceled ? [] : result.filePaths;
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.openDirectoryDialog,
    async (_event, rawRequest: unknown) => {
      assertTrustedIpcSender(_event, IPC_CHANNELS.openDirectoryDialog);
      const request = sanitizeOpenDirectoryDialogRequest(rawRequest);
      const options: OpenDialogOptions = {
        title: request.title,
        defaultPath: request.defaultPath,
        properties: ["openDirectory"],
      };

      const mainWindow = getMainWindow();
      const result = mainWindow
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);

      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      return result.filePaths[0] ?? null;
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.pickFileFromDialog,
    async (_event, rawRequest: unknown) => {
      assertTrustedIpcSender(_event, IPC_CHANNELS.pickFileFromDialog);
      const request = sanitizePickFileDialogRequest(rawRequest);
      const mainWindow = getMainWindow();
      const result = mainWindow
        ? await dialog.showOpenDialog(mainWindow, {
            title: request.title,
            defaultPath: request.defaultPath,
            filters: request.filters,
            properties: ["openFile"],
          })
        : await dialog.showOpenDialog({
            title: request.title,
            defaultPath: request.defaultPath,
            filters: request.filters,
            properties: ["openFile"],
          });

      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }

      const selectedPath = result.filePaths[0];
      if (!selectedPath) {
        return null;
      }

      if (!(await isReadableFileWithinSize(selectedPath))) {
        logDesktop(`Selected file is too large or unreadable: ${selectedPath}`);
        return null;
      }

      try {
        const bytes = await readFileAsync(selectedPath);
        return {
          fileName: basename(selectedPath),
          mimeType: "application/octet-stream",
          dataBase64: bytes.toString("base64"),
        };
      } catch (error) {
        logDesktop(
          `Failed to read selected file: ${error instanceof Error ? error.message : String(error)}`,
        );
        return null;
      }
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.saveFileToDialog,
    async (_event, rawRequest: unknown) => {
      assertTrustedIpcSender(_event, IPC_CHANNELS.saveFileToDialog);
      const request = sanitizeSaveFileDialogRequest(rawRequest);
      if (!request) {
        return false;
      }

      const mainWindow = getMainWindow();
      const result = mainWindow
        ? await dialog.showSaveDialog(mainWindow, {
            title: request.title,
            defaultPath: request.defaultPath
              ? join(request.defaultPath, request.defaultFileName || "")
              : request.defaultFileName,
            filters: request.filters,
          })
        : await dialog.showSaveDialog({
            title: request.title,
            defaultPath: request.defaultPath
              ? join(request.defaultPath, request.defaultFileName || "")
              : request.defaultFileName,
            filters: request.filters,
          });

      if (result.canceled || !result.filePath) {
        return false;
      }

      try {
        const bytes = Buffer.from(request.dataBase64, "base64");
        writeFileSync(result.filePath, bytes);
        return true;
      } catch (error) {
        logDesktop(
          `Failed to save file from dialog: ${error instanceof Error ? error.message : String(error)}`,
        );
        return false;
      }
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.saveFileToPath,
    async (_event, rawRequest: unknown) => {
      assertTrustedIpcSender(_event, IPC_CHANNELS.saveFileToPath);
      const request = sanitizeSaveFileToPathRequest(rawRequest);
      if (!request) {
        return {
          ok: false,
          errorCode: "invalid_request",
        } satisfies SaveFileToPathResult;
      }

      let tempPath: string | null = null;

      try {
        if (!isDesktopPathAllowed(request.directoryPath)) {
          return {
            ok: false,
            errorCode: "invalid_request",
          } satisfies SaveFileToPathResult;
        }

        mkdirSync(request.directoryPath, { recursive: true });

        const bytes = Buffer.from(request.dataBase64, "base64");
        const targetPath = resolveUniqueFilePath(
          request.directoryPath,
          request.fileName,
        );
        tempPath = `${targetPath}.tmp-${Date.now()}`;

        writeFileSync(tempPath, bytes);
        renameSync(tempPath, targetPath);

        return {
          ok: true,
          savedPath: targetPath,
        } satisfies SaveFileToPathResult;
      } catch (error) {
        if (tempPath && existsSync(tempPath)) {
          try {
            unlinkSync(tempPath);
          } catch {
            // Ignore cleanup errors.
          }
        }

        const errorName = error instanceof Error ? error.name : "UnknownError";
        logDesktop(
          `Desktop operation failed operation=desktop.file.save code=write_failed errorName=${errorName}`,
        );
        return {
          ok: false,
          errorCode: "write_failed",
        } satisfies SaveFileToPathResult;
      }
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.downloadPodcastEpisodeToPath,
    async (_event, rawRequest: unknown) => {
      assertTrustedIpcSender(_event, IPC_CHANNELS.downloadPodcastEpisodeToPath);
      const request = sanitizeDownloadPodcastEpisodeToPathRequest(rawRequest);
      if (!request) {
        return {
          ok: false,
          errorCode: "invalid_request",
        } satisfies SaveFileToPathResult;
      }

      if (
        activePodcastDownloads.has(request.transferId) ||
        _event.sender.isDestroyed()
      ) {
        return {
          ok: false,
          errorCode: "invalid_request",
        } satisfies SaveFileToPathResult;
      }

      let tempPath: string | null = null;
      let tempCreated = false;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      const controller = new AbortController();
      const onDestroyed = (): void => controller.abort();
      _event.sender.once("destroyed", onDestroyed);
      activePodcastDownloads.set(request.transferId, {
        controller,
        sender: _event.sender,
      });

      try {
        if (!isDesktopPathAllowed(request.directoryPath)) {
          return {
            ok: false,
            errorCode: "invalid_request",
          } satisfies SaveFileToPathResult;
        }

        mkdirSync(request.directoryPath, { recursive: true });

        const targetPath = resolveUniqueFilePath(
          request.directoryPath,
          request.fileName,
        );
        tempPath = [
          `${targetPath}.tmp`,
          request.transferId,
          String(Date.now()),
        ].join("-");

        const response = await fetchPodcastDownload(
          {
            url: request.url,
            // The dialog sanitizer drops malformed headers. Authorization must
            // inspect the original input so invalid headers fail closed.
            headers: (rawRequest as { headers?: Record<string, string> })
              .headers,
          },
          controller.signal,
          getBackendBaseUrl(),
        );
        reader = response.body?.getReader();
        if (response.status !== 200) {
          throw new Error(`Download failed (${response.status})`);
        }
        if (!reader) {
          throw new Error("Download response did not include a readable body.");
        }

        const contentLengthHeader = response.headers.get("content-length");
        const expectedLength =
          contentLengthHeader !== null && /^\d+$/.test(contentLengthHeader)
            ? Number(contentLengthHeader)
            : null;
        const total = expectedLength ?? 0;
        let received = 0;
        let lastProgressSentAt = 0;
        let lastProgressPercent = -1;

        const sendProgress = (force = false): void => {
          const now = Date.now();
          const progressTotal = total > 0 ? total : received;
          const progressPercent =
            progressTotal > 0
              ? Math.round((received / progressTotal) * 100)
              : 0;
          if (
            !force &&
            progressPercent === lastProgressPercent &&
            now - lastProgressSentAt < 250
          ) {
            return;
          }

          lastProgressSentAt = now;
          lastProgressPercent = progressPercent;
          if (_event.sender.isDestroyed()) {
            controller.abort();
            controller.signal.throwIfAborted();
          }
          _event.sender.send(IPC_CHANNELS.podcastDownloadProgress, {
            transferId: request.transferId,
            received,
            total: progressTotal,
          });
        };

        controller.signal.throwIfAborted();
        const fileHandle = await openAsync(tempPath, "wx");
        tempCreated = true;
        try {
          while (true) {
            controller.signal.throwIfAborted();
            const { done, value } = await reader.read();
            controller.signal.throwIfAborted();
            if (done) {
              break;
            }
            if (!value || value.byteLength === 0) {
              continue;
            }

            await fileHandle.writeFile(value);
            received += value.byteLength;
            sendProgress();
          }
        } finally {
          await fileHandle.close();
        }

        if (
          received === 0 ||
          (expectedLength !== null && received !== expectedLength)
        ) {
          throw new Error("Incomplete download.");
        }
        sendProgress(true);
        controller.signal.throwIfAborted();

        // Another transfer can finish while this one awaits the network/disk.
        // Select and publish synchronously so concurrent IPC handlers cannot
        // choose the same final path and overwrite a successful download.
        const publishedPath = resolveUniqueFilePath(
          request.directoryPath,
          request.fileName,
        );
        renameSync(tempPath, publishedPath);
        tempPath = null;

        return {
          ok: true,
          savedPath: publishedPath,
        } satisfies SaveFileToPathResult;
      } catch (error) {
        const cancelled = controller.signal.aborted;
        // Disk failures and rejected responses must stop Chromium as well.
        controller.abort();
        if (tempCreated && tempPath && existsSync(tempPath)) {
          await unlinkAsync(tempPath).catch(() => undefined);
        }

        if (cancelled) {
          return {
            ok: false,
            errorCode: "cancelled",
          } satisfies SaveFileToPathResult;
        }

        if (
          error instanceof AudiobookPublisherError &&
          error.kind === "insecure_audio_source"
        )
          return {
            ok: false,
            errorCode: "insecure_audio_source",
          } satisfies SaveFileToPathResult;
        const errorName = error instanceof Error ? error.name : "UnknownError";
        logDesktop(
          `Desktop operation failed operation=desktop.podcast.download code=download_failed errorName=${errorName}`,
        );
        return {
          ok: false,
          errorCode: "write_failed",
        } satisfies SaveFileToPathResult;
      } finally {
        try {
          await reader?.cancel();
        } catch {
          // An errored or aborted stream still needs its lock released.
        } finally {
          reader?.releaseLock();
          _event.sender.removeListener("destroyed", onDestroyed);
          activePodcastDownloads.delete(request.transferId);
        }
      }
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.cancelPodcastEpisodeDownloadToPath,
    (_event, rawRequest: unknown) => {
      assertTrustedIpcSender(
        _event,
        IPC_CHANNELS.cancelPodcastEpisodeDownloadToPath,
      );
      const request =
        sanitizeCancelPodcastEpisodeDownloadToPathRequest(rawRequest);
      if (!request) {
        return false;
      }

      const activeDownload = activePodcastDownloads.get(request.transferId);
      if (!activeDownload || activeDownload.sender !== _event.sender) {
        return false;
      }

      activeDownload.controller.abort();
      return true;
    },
  );

  ipcMain.handle(IPC_CHANNELS.readClipboardText, (event) => {
    assertTrustedIpcSender(event, IPC_CHANNELS.readClipboardText);
    return clipboard.readText();
  });

  ipcMain.handle(
    IPC_CHANNELS.writeClipboardText,
    (_event, rawValue: unknown) => {
      assertTrustedIpcSender(_event, IPC_CHANNELS.writeClipboardText);
      if (typeof rawValue !== "string") {
        return false;
      }

      const value = rawValue.slice(0, 50000);
      clipboard.writeText(value);
      return true;
    },
  );

  ipcMain.handle(IPC_CHANNELS.getSystemPath, (_event, rawName: unknown) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.getSystemPath);
    if (!isValidNativePathName(rawName)) {
      return null;
    }

    return app.getPath(rawName);
  });

  ipcMain.handle(IPC_CHANNELS.readTextFile, async (_event, rawFilePath) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.readTextFile);
    if (typeof rawFilePath !== "string") {
      return null;
    }

    const filePath = rawFilePath.trim();
    if (!(await isDesktopReadableFileAllowed(filePath, isDesktopPathAllowed))) {
      return null;
    }

    try {
      return await readFileAsync(filePath, "utf8");
    } catch (error) {
      logDesktop(
        `Failed to read text file: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  });

  ipcMain.handle(IPC_CHANNELS.readBinaryFile, async (_event, rawFilePath) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.readBinaryFile);
    if (typeof rawFilePath !== "string") {
      return null;
    }

    const filePath = rawFilePath.trim();
    if (!(await isDesktopReadableFileAllowed(filePath, isDesktopPathAllowed))) {
      return null;
    }

    try {
      const bytes = await readFileAsync(filePath);
      return {
        fileName: basename(filePath),
        mimeType: "application/octet-stream",
        dataBase64: bytes.toString("base64"),
      };
    } catch (error) {
      logDesktop(
        `Failed to read binary file: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.createLocalMediaUrl,
    async (_event, rawFilePath) => {
      assertTrustedIpcSender(_event, IPC_CHANNELS.createLocalMediaUrl);
      if (typeof rawFilePath !== "string") {
        return null;
      }

      try {
        return await createDesktopLocalMediaUrl(
          rawFilePath,
          isDesktopPathAllowed,
        );
      } catch (error) {
        logDesktop(
          `Failed to create local media URL: ${error instanceof Error ? error.message : String(error)}`,
        );
        return null;
      }
    },
  );

  ipcMain.handle(IPC_CHANNELS.writeTextFile, async (_event, rawRequest) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.writeTextFile);
    const request = sanitizeWriteTextFileRequest(rawRequest);
    if (!request) {
      return false;
    }

    if (!isDesktopPathAllowed(request.filePath)) {
      return false;
    }

    try {
      await mkdirAsync(dirname(request.filePath), { recursive: true });
      await writeFileAsync(request.filePath, request.content, "utf8");
      return true;
    } catch (error) {
      logDesktop(
        `Failed to write text file: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  });

  ipcMain.handle(IPC_CHANNELS.deletePath, async (_event, rawPath) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.deletePath);
    if (typeof rawPath !== "string") {
      return false;
    }

    const targetPath = rawPath.trim();
    if (!targetPath || !isDesktopPathAllowed(targetPath)) return false;

    try {
      const stats = await statAsync(targetPath);
      if (stats.isDirectory()) {
        return false;
      }
      await unlinkAsync(targetPath);
      return true;
    } catch (error) {
      // Retrying a partial multi-file removal must succeed for files already
      // removed. Access/permission errors remain failures, never silent success.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
      logDesktop(
        `Failed to delete path: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  });

  ipcMain.handle(IPC_CHANNELS.pathExists, async (_event, rawPath) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.pathExists);
    if (typeof rawPath !== "string") {
      return false;
    }
    const targetPath = rawPath.trim();
    if (!targetPath) {
      return false;
    }
    if (!isDesktopPathAllowed(targetPath)) {
      return false;
    }
    try {
      await statAsync(targetPath);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle(IPC_CHANNELS.statPath, async (_event, rawPath) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.statPath);
    if (typeof rawPath !== "string") {
      return null;
    }
    const targetPath = rawPath.trim();
    // Unapproved/unavailable paths are not evidence of deletion. In particular,
    // existsSync also returns false for access errors and must not drive pruning.
    if (!targetPath || !isDesktopPathAllowed(targetPath)) return null;

    try {
      const stats = await statAsync(targetPath);
      return {
        exists: true,
        isDirectory: stats.isDirectory(),
        size: stats.size,
        mtimeMs: stats.mtimeMs,
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        return { exists: false, isDirectory: false, size: 0, mtimeMs: 0 };
      }
      logDesktop(
        `Failed to stat path: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.listDirectoryPage,
    async (
      _event,
      rawPath: unknown,
      after: unknown,
    ): Promise<DesktopDirectoryPage> => {
      assertTrustedIpcSender(_event, IPC_CHANNELS.listDirectoryPage);
      const unavailable: DesktopDirectoryPage = {
        status: "unavailable",
        entries: [],
        nextCursor: null,
      };
      if (
        typeof rawPath !== "string" ||
        (after !== undefined &&
          (typeof after !== "string" ||
            !after ||
            after.length > 255 ||
            after === "." ||
            after === ".." ||
            /[\\/\0]/.test(after)))
      )
        return unavailable;
      const directoryPath = rawPath.trim();
      const cursor = typeof after === "string" ? after : undefined;
      if (
        !directoryPath ||
        !isAbsolute(directoryPath) ||
        !isDesktopPathAllowed(directoryPath)
      )
        return unavailable;

      try {
        let dirents;
        try {
          dirents = await readdirAsync(directoryPath, { withFileTypes: true });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT")
            return { status: "complete", entries: [], nextCursor: null };
          throw error;
        }
        // UTF-16 keyset order survives deletion of earlier pages; offsets do not.
        const remaining = dirents
          .filter((dirent) => cursor === undefined || dirent.name > cursor)
          .sort((left, right) =>
            left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
          );
        const scanned = remaining.slice(0, MAX_LIST_DIRECTORY_ENTRIES);
        const entries: DesktopDirectoryPage["entries"] = [];
        for (const dirent of scanned) {
          const fullPath = join(directoryPath, dirent.name);
          if (!isDesktopPathAllowed(fullPath)) return unavailable;
          try {
            const stats = await statAsync(fullPath);
            entries.push({
              name: dirent.name,
              path: fullPath,
              isDirectory: stats.isDirectory(),
              size: stats.size,
              mtimeMs: stats.mtimeMs,
            });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
        }
        if (remaining.length > scanned.length) {
          const nextCursor = scanned[scanned.length - 1]!.name;
          if (
            !nextCursor ||
            nextCursor.length > 255 ||
            nextCursor === "." ||
            nextCursor === ".." ||
            /[\\/\0]/.test(nextCursor)
          )
            return unavailable;
          return { status: "partial", entries, nextCursor };
        }
        return { status: "complete", entries, nextCursor: null };
      } catch (error) {
        logDesktop(
          `Failed to list directory page: ${error instanceof Error ? error.message : String(error)}`,
        );
        return unavailable;
      }
    },
  );

  ipcMain.handle(IPC_CHANNELS.listDirectory, async (_event, rawPath) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.listDirectory);
    if (typeof rawPath !== "string") {
      return [];
    }
    const directoryPath = rawPath.trim();
    if (
      !directoryPath ||
      !isDesktopPathAllowed(directoryPath) ||
      !existsSync(directoryPath)
    ) {
      return [];
    }

    try {
      const dirents = await readdirAsync(directoryPath, {
        withFileTypes: true,
      });
      const entries = await Promise.all(
        dirents.slice(0, MAX_LIST_DIRECTORY_ENTRIES).map(async (dirent) => {
          const name = dirent.name;
          const fullPath = join(directoryPath, name);
          try {
            const stats = await statAsync(fullPath);
            return {
              name,
              path: fullPath,
              isDirectory: dirent.isDirectory(),
              size: stats.size,
              mtimeMs: stats.mtimeMs,
            };
          } catch {
            return null;
          }
        }),
      );

      return entries.filter((entry): entry is NonNullable<typeof entry> =>
        Boolean(entry),
      );
    } catch (error) {
      logDesktop(
        `Failed to list directory: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  });
}
