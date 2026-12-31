import { app, ipcMain, type IpcMainInvokeEvent } from "electron";
import { join } from "node:path";
import { localScope } from "@noquitlingo/shared/local-data/sqlite";
import { MAIN_IPC_CHANNELS as channels } from "../../shared/mainIpcChannels";
import type { ComicOcrStatus } from "../../shared/comicOcr";
import type { DesktopLocalDataStore } from "../localDataStore";
import { ComicEngine } from "./engine";
import { ComicModels, modelBytes } from "./models";
import { clearPages, hasPages, parsePage, readPage, savePage } from "./results";

export function registerComicOcr(options: {
  executable: string;
  assertTrusted(event: IpcMainInvokeEvent, channel: string): void;
  getStore(): Promise<DesktopLocalDataStore>;
  isActiveBackend(base: string): boolean;
}) {
  const models = new ComicModels(
    join(app.getPath("userData"), "comic-ocr-models"),
  );
  const engine = new ComicEngine(options.executable);
  let owner: { scope: string; controller: AbortController } | undefined;
  let active: { requestId: string; controller: AbortController } | undefined;
  let downloading: AbortController | undefined;
  let received = 0;
  let mutating = false;

  function disconnect() {
    owner?.controller.abort();
    owner = undefined;
    downloading?.abort();
    active?.controller.abort();
    void engine.stop().catch(() => {});
  }
  const isBusy = () => !!active || !!downloading || mutating;
  const status = (installed: boolean): ComicOcrStatus => ({
    installed,
    installing: !!downloading,
    bytes: modelBytes,
    received: installed ? modelBytes : received,
  });

  async function dispatch(
    event: IpcMainInvokeEvent,
    action: string,
    arg: unknown,
    requestId: unknown,
    bytes: unknown,
  ) {
    if (action === "setOwner") {
      if (arg === owner?.scope) return;
      disconnect();
      if (arg === null) return;
      const scope = localScope(arg);
      if (!options.isActiveBackend(JSON.parse(scope)[0])) throw new Error();
      owner = { scope, controller: new AbortController() };
      return;
    }
    const current = owner;
    if (!current) throw new Error();
    const {
      scope,
      controller: { signal },
    } = current;
    function check() {
      signal.throwIfAborted();
      if (owner !== current || !options.isActiveBackend(JSON.parse(scope)[0]))
        throw new Error();
    }
    function send(installed = false) {
      if (!signal.aborted && !event.sender.isDestroyed())
        event.sender.send(channels.comicOcrProgress, status(installed));
    }
    check();
    switch (action) {
      case "status": {
        const installed = !downloading ? await models.installed() : false;
        check();
        const hasResults = await hasPages(await options.getStore(), scope);
        check();
        return { ...status(installed), hasResults };
      }
      case "cancelInstall":
        downloading?.abort();
        return;
      case "cancel":
        if (active && active.requestId === arg) active.controller.abort();
        return;
      case "install": {
        if (isBusy()) throw new Error();
        const controller = new AbortController();
        downloading = controller;
        received = 0;
        send();
        let success = false,
          last = 0;
        try {
          await engine.stop();
          await models.install(controller.signal, (n) => {
            received = n;
            if (Date.now() - last > 150) {
              last = Date.now();
              send();
            }
          });
          check();
          success = true;
        } finally {
          downloading = undefined;
          received = 0;
          send(success);
        }
        return;
      }
      case "clearResults":
      case "removeModel": {
        if (isBusy()) throw new Error();
        mutating = true;
        try {
          if (action === "clearResults") {
            if (arg !== scope) throw new Error();
            await clearPages(await options.getStore(), scope, signal);
          } else {
            await engine.stop();
            check();
            await models.remove();
            send();
          }
        } finally {
          mutating = false;
        }
        return;
      }
      case "read":
      case "scan": {
        const page = parsePage(arg);
        if (page.scope !== scope) throw new Error();
        if (action === "read") {
          const result = await readPage(await options.getStore(), page);
          check();
          return result;
        }
        if (
          isBusy() ||
          typeof requestId !== "string" ||
          !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId) ||
          !(bytes instanceof Uint8Array) ||
          !bytes.byteLength ||
          bytes.byteLength > 50 * 1024 * 1024
        )
          throw new Error();
        const controller = new AbortController();
        active = { requestId, controller };
        try {
          const store = await options.getStore();
          const generation = await store.generation(scope);
          if (!generation || !(await models.installed(controller.signal)))
            throw new Error();
          check();
          const payload = await engine.scan(
            models.directories(),
            bytes,
            controller.signal,
          );
          check();
          controller.signal.throwIfAborted();
          const result = await savePage(store, page, generation, payload);
          check();
          return result;
        } finally {
          active = undefined;
        }
      }
      default:
        throw new Error();
    }
  }
  ipcMain.handle(channels.comicOcr, async (event, action, arg, id, bytes) => {
    options.assertTrusted(event, channels.comicOcr);
    try {
      return await dispatch(event, action, arg, id, bytes);
    } catch {
      throw new Error("comic_device_unavailable");
    }
  });
  return { disconnect, isBusy };
}
