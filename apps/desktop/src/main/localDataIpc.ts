import type { IpcMainInvokeEvent } from "electron";
import {
  LOCAL_DATA_LIMITS,
  localBatch,
  localBatchChanges,
  localCheckpointIdPageQuery,
  localInteger,
  localQuery,
  localScope,
  localString,
  type LocalChange,
} from "@lumoralingo/shared/local-data/sqlite";
import { MAIN_IPC_CHANNELS } from "../shared/mainIpcChannels";
import type { DesktopLocalDataStore } from "./localDataStore";

export function registerLocalDataIpcHandlers(options: {
  handle(
    channel: string,
    listener: (
      event: IpcMainInvokeEvent,
      ...args: unknown[]
    ) => Promise<unknown>,
  ): void;
  assertTrusted(event: IpcMainInvokeEvent, channel: string): void;
  getStore(): Promise<DesktopLocalDataStore>;
  notifyPeers(event: IpcMainInvokeEvent, change: LocalChange): void;
}) {
  const register = (
    channel: string,
    work: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>,
  ) => {
    options.handle(channel, async (event, ...args) => {
      options.assertTrusted(event, channel);
      try {
        return await work(event, ...args);
      } catch {
        throw new Error("Local data unavailable");
      }
    });
  };
  register(MAIN_IPC_CHANNELS.localDataAdmit, async (event, input) => {
    const scope = localScope(input),
      store = await options.getStore();
    const generation = await store.admit(scope);
    options.notifyPeers(event, {
      scope,
      generation,
      collections: [],
      kind: "admission",
    });
    return generation;
  });
  register(MAIN_IPC_CHANNELS.localDataGeneration, async (_event, scope) =>
    (await options.getStore()).generation(localScope(scope)),
  );
  register(MAIN_IPC_CHANNELS.localDataQuery, async (_event, scope, query) =>
    (await options.getStore()).query(localScope(scope), localQuery(query)),
  );
  register(MAIN_IPC_CHANNELS.localDataCheckpoint, async (_event, scope, id) =>
    (await options.getStore()).checkpoint(localScope(scope), localString(id)),
  );
  register(
    MAIN_IPC_CHANNELS.localDataCheckpointIdPage,
    async (_event, scope, query) => {
      const store = await options.getStore();
      return store.checkpointIdPage!(
        localScope(scope),
        localCheckpointIdPageQuery(query),
      );
    },
  );
  register(
    MAIN_IPC_CHANNELS.localDataApply,
    async (event, input, version, inputBatch) => {
      const scope = localScope(input),
        generation = localInteger(version),
        batch = localBatch(inputBatch);
      const result = await (
        await options.getStore()
      ).apply(scope, generation, batch);
      if (result.status === "committed")
        options.notifyPeers(event, {
          scope,
          generation,
          collections: result.collections,
          ...localBatchChanges(batch),
          kind: "commit",
        });
      return result;
    },
  );
  register(
    MAIN_IPC_CHANNELS.localDataOperations,
    async (_event, scope, limit) =>
      (await options.getStore()).operations(
        localScope(scope),
        localInteger(limit, 200),
      ),
  );
  register(
    MAIN_IPC_CHANNELS.localDataQuarantine,
    async (_event, scope, id, state) => {
      if (state !== "conflict" && state !== "restricted")
        throw new Error("Invalid local operation state");
      return (await options.getStore()).quarantine(
        localScope(scope),
        localString(id, LOCAL_DATA_LIMITS.operationId),
        state,
      );
    },
  );
  register(MAIN_IPC_CHANNELS.localDataPurge, async (event, input) => {
    const scope = localScope(input),
      store = await options.getStore();
    if (!store.purge) throw new Error("Account erasure is unavailable");
    await store.purge(scope);
    options.notifyPeers(event, {
      scope,
      generation: await store.generation(scope),
      collections: [],
      kind: "restriction",
    });
  });
  register(MAIN_IPC_CHANNELS.localDataRestrict, async (event, input) => {
    const scope = localScope(input),
      store = await options.getStore();
    await store.restrict(scope);
    options.notifyPeers(event, {
      scope,
      generation: await store.generation(scope),
      collections: [],
      kind: "restriction",
    });
  });
}
