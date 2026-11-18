import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as sqlite from "node:sqlite";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { loadDesktopTs } from "./test-helpers/typescript-runtime.mjs";

const { createDesktopCacheDatabase } = loadDesktopTs("main/cacheDatabase.ts", {
  "node:fs": fs,
  "node:path": path,
  "node:sqlite": sqlite,
});

test("standalone reads and writes stay outside another caller's rollback", async () => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), "lumora-cache-owner-"));
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let database;
  try {
    database = await createDesktopCacheDatabase(
      path.join(directory, "owner.sqlite"),
      async (driver) => driver,
    );
    await database.run("CREATE TABLE sample(id INTEGER)");
    const rollback = assert.rejects(
      database.transaction(async (connection) => {
        await connection.run("INSERT INTO sample VALUES (1)");
        entered.resolve();
        await release.promise;
        throw new Error("rollback fixture");
      }),
      /rollback fixture/,
    );
    await entered.promise;
    const reading = database.all("SELECT id FROM sample");
    const writing = database.run("INSERT INTO sample VALUES (2)");
    release.resolve();
    await rollback;
    assert.deepEqual(
      Array.from(await reading, (row) => row.id),
      [],
    );
    await writing;
    assert.deepEqual(
      Array.from(await database.all("SELECT id FROM sample"), (row) => row.id),
      [2],
    );
  } finally {
    release.resolve();
    await database?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
  await assert.rejects(database.all("SELECT id FROM sample"), /closed/);
});
