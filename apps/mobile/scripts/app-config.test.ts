import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const base = require("../app.json").expo;
const appConfig = require("../app.config.js");

afterEach(() => vi.unstubAllEnvs());

describe("isolated linked dictionary acceptance identity", () => {
  it.each([undefined, "0", "true"])(
    "keeps the normal identity and capability disabled for %s",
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
