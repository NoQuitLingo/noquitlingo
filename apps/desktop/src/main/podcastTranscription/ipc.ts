import { app, ipcMain, type IpcMainInvokeEvent } from "electron";
import { join } from "node:path";
import {
  localScope,
  LOCAL_DATA_LIMITS,
} from "@noquitlingo/shared/local-data/sqlite";
import { MAIN_IPC_CHANNELS as channels } from "../../shared/mainIpcChannels";
import type {
  PodcastDeviceJob,
  PodcastDeviceProgress,
} from "../../shared/podcastTranscription";
import type { DesktopLocalDataStore } from "../localDataStore";
import { isDesktopPathAllowed } from "../pathSecurity";
import {
  PodcastModels,
  modelCatalog,
  modelBytes,
  modelId,
  modelsOverlap,
  type ModelId,
} from "./models";
import { listDevices, transcribe } from "./engine";
import { readAudioIndex, resolveAudio } from "./audio";
import {
  manifests,
  hasResult,
  readResult,
  replaceResult,
  versionFor,
} from "./results";

function episodeId(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new Error("Invalid episode");
  return value;
}
function parseJob(input: unknown): PodcastDeviceJob {
  const job = input as PodcastDeviceJob;
  if (
    !job ||
    typeof job.hardware !== "string" ||
    !/^[a-zA-Z0-9_.:-]{1,128}$/.test(job.hardware) ||
    typeof job.requestId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(job.requestId)
  )
    throw new Error("Invalid job");
  return {
    scope: localScope(job.scope),
    episodeId: episodeId(job.episodeId),
    requestId: job.requestId,
    model: modelId(job.model),
    hardware: job.hardware,
  };
}

type Owner = { scope: string; controller: AbortController };

export function registerPodcastTranscription(options: {
  runtimeDirectory: string;
  assertTrusted(event: IpcMainInvokeEvent, channel: string): void;
  getStore(): Promise<DesktopLocalDataStore>;
  isActiveBackend(base: string): boolean;
}) {
  const models = new PodcastModels(
    join(app.getPath("userData"), "podcast-models"),
  );
  const appData = app.getPath("appData");
  const changes = new Map<ModelId, AbortController>();
  let owner: Owner | undefined;
  let active:
    { job: PodcastDeviceJob; controller: AbortController } | undefined;
  const removals = new Set<number>();

  function disconnect() {
    owner?.controller.abort();
    owner = undefined;
    active?.controller.abort();
    for (const change of changes.values()) change.abort();
  }
  function requireOwner(scope: unknown) {
    if (
      !owner ||
      scope !== owner.scope ||
      !options.isActiveBackend(JSON.parse(owner.scope)[0])
    )
      throw new Error("No active owner");
    return owner;
  }
  async function generate(
    job: PodcastDeviceJob,
    send: (value: PodcastDeviceProgress) => void,
  ) {
    const { scope, hardware, model, requestId, episodeId: id } = job;
    requireOwner(scope);
    if (
      active ||
      [...changes.keys()].some((id) => modelsOverlap(model, id)) ||
      removals.has(id)
    )
      throw new Error("Already busy");
    const controller = new AbortController();
    active = { job, controller };
    const { signal } = controller;
    const check = () => {
      signal.throwIfAborted();
      requireOwner(scope);
    };
    const audio = async () =>
      resolveAudio(
        await readAudioIndex(appData, scope),
        id,
        isDesktopPathAllowed,
        signal,
      );
    try {
      send({ type: "job", requestId, stage: "loading" });
      const store = await options.getStore();
      const generation = await store.generation(scope);
      if (!generation) throw new Error("Unavailable local owner");
      const file = await audio();
      const verified = await models.verifiedModel(model, signal);
      check();
      const transcript = await transcribe(
        options.runtimeDirectory,
        file.path,
        verified,
        hardware,
        signal,
        (device) => {
          if (!signal.aborted)
            send({ type: "job", requestId, stage: "transcribing", device });
        },
      );
      check();
      send({ type: "job", requestId, stage: "saving" });
      const current = await audio();
      if (
        file.sha !== current.sha ||
        file.path !== current.path ||
        file.updatedAt !== current.updatedAt
      )
        throw new Error("Episode audio replaced");
      await replaceResult(
        store,
        scope,
        generation,
        id,
        file.sha,
        { model: modelCatalog[model], transcript },
        check,
      );
      check();
    } finally {
      active = undefined;
    }
  }

  async function dispatch(
    event: IpcMainInvokeEvent,
    action: unknown,
    arg: unknown,
    value: unknown,
  ) {
    if (action === "setOwner") {
      if (arg === owner?.scope) return;
      disconnect();
      if (arg !== null) {
        const scope = localScope(arg);
        if (!options.isActiveBackend(JSON.parse(scope)[0]))
          throw new Error("Inactive backend");
        owner = { scope, controller: new AbortController() };
      }
      return;
    }
    const current = requireOwner(owner?.scope);
    const {
      scope,
      controller: { signal },
    } = current;
    const check = () => {
      signal.throwIfAborted();
      requireOwner(scope);
    };
    const send = (progress: PodcastDeviceProgress) => {
      if (!signal.aborted && !event.sender.isDestroyed())
        event.sender.send(channels.podcastDeviceProgress, progress);
    };
    switch (action) {
      case "models":
        return models.status();
      case "devices":
        return listDevices(options.runtimeDirectory, signal);
      case "install":
      case "removeModel": {
        const id = modelId(arg);
        if (
          [...changes.keys()].some((changed) => modelsOverlap(changed, id)) ||
          (active && modelsOverlap(active.job.model, id))
        )
          throw new Error("Model busy");
        const change = new AbortController();
        changes.set(id, change);
        try {
          if (action === "removeModel") return await models.remove(id);
          const total = modelBytes(id);
          let last = 0;
          await models.install(id, change.signal, (received) => {
            if (received !== total && Date.now() - last < 150) return;
            last = Date.now();
            send({ type: "install", model: id, received });
          });
          return;
        } finally {
          changes.delete(id);
        }
      }
      case "cancelInstall":
        changes.get(modelId(arg))?.abort();
        return;
      case "start":
        return generate(parseJob(arg), send);
      case "cancel":
        if (
          active &&
          active.job.requestId === arg &&
          active.job.scope === scope
        )
          active.controller.abort();
        return;
      case "ready": {
        requireOwner(arg);
        if (!Array.isArray(value) || value.length > LOCAL_DATA_LIMITS.page)
          throw new Error("Invalid page");
        const ids = value.map(episodeId);
        if (!ids.length) return [];
        const rows = await manifests(await options.getStore(), scope, ids);
        if (!rows.size) return [];
        const index = await readAudioIndex(appData, scope).catch(() => null);
        if (!index) return [];
        const ready: number[] = [];
        for (const id of ids) {
          if (!hasResult(rows, id)) continue;
          const file = await resolveAudio(
            index,
            id,
            isDesktopPathAllowed,
            signal,
          ).catch(() => null);
          check();
          if (file && versionFor(rows, id, file.sha)) ready.push(id);
        }
        return ready;
      }
      case "read":
      case "removeTranscript": {
        requireOwner(arg);
        const id = episodeId(value);
        const store = await options.getStore();
        const rows = await manifests(store, scope, [id]);
        if (!rows.size) return null;
        const index = await readAudioIndex(appData, scope).catch(() => null);
        const file =
          index &&
          (await resolveAudio(index, id, isDesktopPathAllowed, signal).catch(
            () => null,
          ));
        check();
        const version = file && versionFor(rows, id, file.sha);
        if (!file || !version) {
          if (action === "read") return null;
          throw new Error("Episode audio unavailable");
        }
        if (action === "read") {
          const result = await readResult(
            store,
            scope,
            id,
            file.sha,
            file.updatedAt,
            version,
          );
          check();
          return result;
        }
        if (active?.job.episodeId === id || removals.has(id))
          throw new Error("Episode busy");
        removals.add(id);
        try {
          await replaceResult(
            store,
            scope,
            await store.generation(scope),
            id,
            file.sha,
            null,
            check,
          );
        } finally {
          removals.delete(id);
        }
        return;
      }
      default:
        throw new Error("Unrecognized command");
    }
  }
  ipcMain.handle(channels.podcastDevice, async (event, action, arg, value) => {
    options.assertTrusted(event, channels.podcastDevice);
    try {
      return await dispatch(event, action, arg, value);
    } catch {
      throw new Error("podcast_device_unavailable");
    }
  });
  return {
    disconnect,
    isBusy: () => !!active || changes.size > 0 || removals.size > 0,
  };
}
