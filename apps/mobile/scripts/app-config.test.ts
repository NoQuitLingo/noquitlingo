import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const base = require("../app.json").expo;
const appConfig = require("../app.config.js");
const withLinkedDictionaries = require("../plugins/with-linked-dictionaries.js");

afterEach(() => vi.unstubAllEnvs());

describe("linked dictionary default capability", () => {
  it.each([
    [undefined, true],
    ["1", true],
    ["0", false],
  ])(
    "maps availability override %s to %s without changing identity",
    async (flag, enabled) => {
      vi.stubEnv("LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE", undefined);
      vi.stubEnv("LUMORALINGO_LINKED_DICTIONARIES_ENABLED", flag);
      const config = appConfig();
      expect(config.android.package).toBe(base.android.package);
      expect(config.extra.linkedDictionariesEnabled).toBe(enabled);
      const modified = withLinkedDictionaries(config);
      const result = await modified.mods.android.gradleProperties({
        ...modified,
        modResults: [
          { type: "property", key: "lumoraLinkedDictionaries", value: "false" },
          { type: "property", key: "unrelated", value: "kept" },
        ],
        modRequest: {
          platform: "android",
          modName: "gradleProperties",
          introspect: false,
        },
      });
      expect(result.modResults).toEqual([
        { type: "property", key: "unrelated", value: "kept" },
        {
          type: "property",
          key: "lumoraLinkedDictionaries",
          value: String(enabled),
        },
      ]);
    },
  );

  it("does not override an explicit opt-out for acceptance builds", () => {
    vi.stubEnv("LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE", "1");
    vi.stubEnv("LUMORALINGO_LINKED_DICTIONARIES_ENABLED", "0");
    const config = appConfig();
    expect(config.extra.linkedDictionaryAcceptance).toBe(true);
    expect(config.extra.linkedDictionariesEnabled).toBe(false);
  });
});

describe("isolated linked dictionary acceptance identity", () => {
  it.each([undefined, "0", "true"])(
    "keeps the normal identity without an acceptance flag for %s",
    (flag) => {
      vi.stubEnv("LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE", flag);
      vi.stubEnv(
        "LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE_VARIANT",
        "offline",
      );
      const config = appConfig();
      expect(config.name).toBe(base.name);
      expect(config.scheme).toBe(base.scheme);
      expect(config.android).toEqual(base.android);
      expect(config.extra.linkedDictionaryAcceptance).toBe(false);
    },
  );

  it("preserves the existing explicitly enabled development variant", () => {
    vi.stubEnv("LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE", "1");
    vi.stubEnv("LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE_VARIANT", undefined);
    const config = appConfig();
    expect(config.android.package).toBe("com.lumoralingo.practice.linkeddev");
    expect(config.scheme).toBe("lumoralingo-linkeddev");
    expect(config.extra.linkedDictionaryAcceptance).toBe(true);
  });

  it("isolates bundled offline acceptance from both existing apps", () => {
    vi.stubEnv("LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE", "1");
    vi.stubEnv("LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE_VARIANT", "offline");
    const config = appConfig();
    expect(config.name).toBe("Lumora Linked Offline");
    expect(config.scheme).toBe("lumoralingo-linkedoffline");
    expect(config.android.package).toBe(
      "com.lumoralingo.practice.linkedoffline",
    );
    expect(config.extra.linkedDictionaryAcceptance).toBe(true);
    expect(config.android.permissions).toEqual(base.android.permissions);
    expect(config.plugins).toEqual([
      ...base.plugins,
      "./plugins/with-linked-dictionaries",
    ]);
  });
});
