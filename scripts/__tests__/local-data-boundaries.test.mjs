import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  auditBoundaries,
  inspectSource,
  readFeatureDeclarations,
} from "../local-data-boundaries.mjs";

const consumer = "consumer.ts";

const rejectedSources = [
  [
    "aliased apiGet",
    'import { apiGet as load } from "@lumoralingo/api"; load("/items");',
    /Transport\/storage symbol apiGet/,
  ],
  [
    "API namespace",
    'import * as api from "@lumoralingo/api"; api.apiGet("/items");',
    /Unbounded namespace\/default import/,
  ],
  [
    "dynamic API import",
    'const api = await import("@lumoralingo/api");',
    /Dynamic package import/,
  ],
  ["raw fetch", 'fetch("/items");', /Raw fetch reference/],
  [
    "window fetch",
    'window.fetch("/items");',
    /global transport or storage access/,
  ],
  [
    "indexedDB element access",
    'window["indexedDB"].open("items");',
    /global transport or storage access/,
  ],
  [
    "globalThis fetch",
    'globalThis.fetch("/items");',
    /global transport or storage access/,
  ],
  [
    "global alias",
    'const host = globalThis; const alias = host; alias.fetch("/items");',
    /global transport or storage access/,
  ],
  [
    "SQLite module",
    'import { openDatabaseAsync } from "expo-sqlite";',
    /Raw transport\/storage module: expo-sqlite/,
  ],
  [
    "MMKV module",
    'import { MMKV as Store } from "react-native-mmkv";',
    /Raw transport\/storage module: react-native-mmkv/,
  ],
  [
    "file module",
    'import { readAsStringAsync } from "expo-file-system";',
    /Raw transport\/storage module: expo-file-system/,
  ],
  [
    "Node file module",
    'import { readFileSync } from "node:fs";',
    /Raw transport\/storage module: node:fs/,
  ],
  [
    "authService.post alias",
    'import { authService } from "@lumoralingo/api"; const post = authService.post;',
    /Auth credentials\/HTTP/,
  ],
  [
    "aliased auth object post",
    'import { authService as session } from "@lumoralingo/api"; const auth = session; auth.post("/items", {});',
    /Auth credentials\/HTTP/,
  ],
  ...[
    "getRetainedCurrentUser",
    "getCachedCurrentUser",
    "isTokenExpired",
    "getAccessToken",
  ].map((method) => [
    `auth credential/profile inspection ${method}`,
    `import { authService as session } from "@lumoralingo/api"; session.${method}();`,
    /Auth credentials\/HTTP/,
  ]),
];

for (const [name, source, message] of rejectedSources) {
  test(`inspectSource rejects ${name}`, () => {
    const result = inspectSource(consumer, source);
    assert.ok(
      result.failures.some((failure) => message.test(failure.message)),
      name,
    );
    assert.ok(
      result.failures.every(
        (failure) => failure.file === consumer && failure.line >= 1,
      ),
    );
  });
}

test("type-only API imports and named domain facades remain permitted", () => {
  const source = `
    import type { apiGet, authService } from "@lumoralingo/api";
    import { type apiPost } from "@lumoralingo/api";
    export type { apiPut } from "@lumoralingo/api";
    import { useNavigationReadModel as readNavigation } from "@lumoralingo/shared";
    export { useSourceLibraryReadModel } from "@lumoralingo/shared";
    readNavigation();
  `;
  assert.deepEqual(inspectSource(consumer, source), {
    failures: [],
    dependencies: [],
  });
});

test("type queries describe a domain fetch signature without acquiring transport", () => {
  const source = `
    declare const resource: { fetch(): Promise<unknown> };
    let response: Awaited<ReturnType<typeof resource.fetch>>;
    type NetworkSignature = typeof globalThis.fetch;
  `;
  assert.deepEqual(inspectSource(consumer, source).failures, []);
});

test("a type assertion cannot hide the runtime global fetch capability", () => {
  const result = inspectSource(
    consumer,
    "const acquire = fetch as typeof globalThis.fetch;",
  );
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0].message, /Raw fetch reference/);
});

test("an explicit allowance permits only its named transport symbol", () => {
  const get = 'import { apiGet as load } from "@lumoralingo/api";';
  assert.deepEqual(inspectSource(consumer, get, ["apiGet"]).failures, []);
  const result = inspectSource(
    consumer,
    `${get}\nimport { apiPost } from "@lumoralingo/api";`,
    ["apiGet"],
  );
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0].message, /symbol apiPost/);
});

test("auth session metadata is not confused with HTTP access", () => {
  assert.deepEqual(
    inspectSource(
      consumer,
      `
    import { authService as session } from "@lumoralingo/api";
    session.getBaseUrl();
    session.getSessionScope();
    session.getVerifiedLocalSubject(session.getSessionScope());
  `,
    ).failures,
    [],
  );
});

function fixture(t, sources) {
  const repo = mkdtempSync(join(tmpdir(), "local-data-boundaries-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  for (const [file, source] of Object.entries(sources)) {
    const path = join(repo, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source, "utf8");
  }
  return repo;
}

test("relative re-exports cannot hide a function helper wrapping raw fetch", (t) => {
  const repo = fixture(t, {
    "consumer.ts": 'import { load } from "./barrel"; load();',
    "barrel.ts": 'export { load } from "./helpers/load";',
    "helpers/load.ts": 'export function load() { return fetch("/items"); }',
  });
  const result = auditBoundaries(repo, [consumer], {});
  assert.deepEqual(result.visited, [consumer, "barrel.ts", "helpers/load.ts"]);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].file, "helpers/load.ts");
  assert.match(result.failures[0].message, /Raw fetch reference/);
});

test("an unresolved relative helper fails closed", (t) => {
  const repo = fixture(t, {
    "consumer.ts": 'import { load } from "./missing";',
  });
  const result = auditBoundaries(repo, [consumer], {});
  assert.deepEqual(result.visited, [consumer]);
  assert.deepEqual(result.failures, [
    { file: consumer, line: 1, message: "Unresolved helper: ./missing" },
  ]);
});

test("only the exact delegated seam stops traversal, not its directory", (t) => {
  const repo = fixture(t, {
    "consumer.ts": 'import { load } from "./owners/owner"; load();',
    "neighbor-consumer.ts": 'import { load } from "./owners/neighbor"; load();',
    "owners/owner.ts": 'export function load() { return fetch("/owned"); }',
    "owners/neighbor.ts":
      'export function load() { return fetch("/unowned"); }',
  });
  const seam = {
    owner: "fixture transport owner",
    reason: "Exact separately owned module",
  };
  const seams = { "owners/owner.ts": seam };
  const stopped = auditBoundaries(repo, [consumer], seams);
  assert.deepEqual(stopped.visited, [consumer]);
  assert.deepEqual(stopped.failures, []);
  assert.deepEqual(stopped.delegated, ["owners/owner.ts"]);

  const neighbor = auditBoundaries(repo, ["neighbor-consumer.ts"], seams);
  assert.deepEqual(neighbor.visited, [
    "neighbor-consumer.ts",
    "owners/neighbor.ts",
  ]);
  assert.equal(neighbor.failures.length, 1);
  assert.equal(neighbor.failures[0].file, "owners/neighbor.ts");
  assert.match(neighbor.failures[0].message, /Raw fetch reference/);

  const directory = auditBoundaries(repo, [consumer], { "owners/": seam });
  assert.deepEqual(directory.visited, [consumer, "owners/owner.ts"]);
  assert.equal(directory.failures.length, 1);
  assert.match(directory.failures[0].message, /Raw fetch reference/);
});

test("reads literal feature definitions with a platforms const", () => {
  const source = `
    const platforms = ["mobile", "desktop", "browser"] as const;
    export const example = defineFeatureData({
      id: "example",
      preparation: { mode: "on-demand", owner: "Example", detail: "Explicit admission" },
      resources: [{ id: "items", policy: "synced-records", owner: "Example", representation: 1, platforms }],
      commands: [{ id: "save", mode: "local", owner: "Example" }]
    });
  `;
  const declarations = readFeatureDeclarations("feature.ts", source);
  assert.deepEqual([...declarations.keys()], ["example"]);
  assert.deepEqual(declarations.get("example"), {
    id: "example",
    preparation: {
      mode: "on-demand",
      owner: "Example",
      detail: "Explicit admission",
    },
    resources: [
      {
        id: "items",
        policy: "synced-records",
        owner: "Example",
        representation: 1,
        platforms: ["mobile", "desktop", "browser"],
      },
    ],
    commands: [{ id: "save", mode: "local", owner: "Example" }],
  });
});

const nonliteralFeatures = [
  [
    "computed property",
    'const key = "id"; const example = defineFeatureData({ [key]: "example" });',
  ],
  [
    "object spread",
    'const base = { id: "example" }; const example = defineFeatureData({ ...base });',
  ],
  [
    "computed platforms",
    'const platforms = getPlatforms(); const example = defineFeatureData({ id: "example", platforms });',
  ],
  [
    "platform array spread",
    'const base = ["mobile"]; const platforms = [...base]; const example = defineFeatureData({ id: "example", platforms });',
  ],
];

for (const [name, source] of nonliteralFeatures) {
  test(`feature declarations fail closed on ${name}`, () => {
    assert.throws(
      () => readFeatureDeclarations("feature.ts", source),
      /Computed feature property|Nonliteral feature declaration/,
    );
  });
}
