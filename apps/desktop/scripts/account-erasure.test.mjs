import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { createDesktopLocalDataStore } from "../out/main/localDataStore.js";
import { registerLocalDataIpcHandlers } from "../out/main/localDataIpc.js";

const root = await mkdtemp(join(tmpdir(), "lumora-account-erasure-"));
const path = join(root, "client-data.sqlite");
let store = await createDesktopLocalDataStore(path);
const handlers = new Map(),
  changes = [];
const event = { trusted: true };
registerLocalDataIpcHandlers({
  handle: (name, handler) => handlers.set(name, handler),
  assertTrusted: (sender) => assert.equal(sender.trusted, true),
  getStore: async () => store,
  notifyPeers: (_event, change) => changes.push(change),
});
let api;
runInNewContext(
  await readFile(new URL("../out/preload/index.js", import.meta.url), "utf8"),
  {
    require: (name) => {
      assert.equal(name, "electron");
      return {
        contextBridge: {
          exposeInMainWorld: (_name, value) => {
            api = value;
          },
        },
        ipcRenderer: {
          invoke: (channel, ...args) => handlers.get(channel)(event, ...args),
        },
      };
    },
    process: { platform: process.platform },
  },
);
const alice = '["https://backend.test","account-a"]';
const bob = '["https://backend.test","account-b"]';
const local = '["http://desktop.local","local:one"]';
try {
  for (const scope of [alice, bob, local]) {
    const generation = await api.localData.admit(scope);
    await api.localData.apply(scope, generation, {
      origin: "local",
      upserts: [
        {
          collection: "notes",
          id: "note",
          parent: "",
          order: "note",
          search: "private",
          revision: null,
          value: { text: "Private note" },
        },
      ],
      operation: {
        id: "pending",
        command: "notes.update",
        collection: "notes",
        entityId: "note",
        payload: { text: "Private note" },
        basis: null,
      },
    });
  }
  await api.localData.purge(alice);
  assert.deepEqual(
    await api.localData.query(alice, { collection: "notes", limit: 10 }),
    { records: [], next: null },
  );
  assert.deepEqual(await api.localData.operations(alice, 10), []);
  for (const scope of [bob, local])
    assert.equal(
      (await api.localData.query(scope, { collection: "notes", limit: 10 }))
        .records.length,
      1,
    );
  assert(
    changes.some(
      (change) => change.kind === "restriction" && change.scope === alice,
    ),
  );
  event.trusted = false;
  await assert.rejects(api.localData.purge(bob));
  event.trusted = true;
  await store.close();
  store = await createDesktopLocalDataStore(path);
  await assert.rejects(api.localData.admit(alice));
  assert.equal(
    (await api.localData.query(bob, { collection: "notes", limit: 10 })).records
      .length,
    1,
  );
  await api.localData.purge(alice);
} finally {
  await store.close();
  await rm(root, { recursive: true, force: true });
}
console.log(
  "Desktop account erasure: preload → trusted IPC → durable SQL PASS",
);
