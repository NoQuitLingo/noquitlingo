import { beforeEach, describe, expect, it, vi } from "vitest";

import { UI_LOCALE_BOOTSTRAP_STORAGE_KEY } from "@lumoralingo/i18n";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US" }],
}));

import {
  applyMobileLayoutDirection,
  initializeMobileI18n,
  readMobileUiLocalePreference,
  resetMobileI18nForTests,
  synchronizeMobileUiLocale,
} from "./mobileI18n";

function createStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

describe("mobile i18n bootstrap", () => {
  beforeEach(() => resetMobileI18nForTests());

  it("falls back to the persisted Zustand snapshot during migration", () => {
    const storage = createStorage({
      "lumoralingo-settings": JSON.stringify({
        state: { uiLocalePreference: "zh-CN" },
      }),
    });

    expect(readMobileUiLocalePreference(storage)).toBe("zh-CN");
  });

  it("initializes from the platform locale and writes a first-paint mirror", async () => {
    const storage = createStorage();

    const { runtime, resolution } = await initializeMobileI18n({
      storage,
      preferredLanguages: ["zh-Hans-CN", "en-US"],
    });

    expect(resolution).toMatchObject({
      preference: "system",
      locale: "zh-CN",
    });
    expect(runtime.t("common:actions.cancel")).toBe("取消");
    expect(storage.values.get(UI_LOCALE_BOOTSTRAP_STORAGE_KEY)).toBe("system");
  });

  it("keeps an explicit locale when the system locale changes", async () => {
    const storage = createStorage({
      [UI_LOCALE_BOOTSTRAP_STORAGE_KEY]: "en-US",
    });
    await initializeMobileI18n({
      storage,
      preferredLanguages: ["zh-CN"],
    });

    const resolution = await synchronizeMobileUiLocale("en-US", {
      storage,
      preferredLanguages: ["zh-CN"],
    });

    expect(resolution.locale).toBe("en-US");
  });

  it("re-resolves system preference to independent Traditional Chinese", async () => {
    const storage = createStorage();
    await initializeMobileI18n({ storage, preferredLanguages: ["en-US"] });

    const resolution = await synchronizeMobileUiLocale("system", {
      storage,
      preferredLanguages: ["zh-TW"],
    });

    expect(resolution.locale).toBe("zh-TW");
  });

  it("persists RTL preference and reloads when native layout direction changes", async () => {
    const forceRTL = vi.fn();
    const allowRTL = vi.fn();
    const reloadApp = vi.fn(async () => undefined);

    const changed = await applyMobileLayoutDirection("rtl", {
      layoutDirectionManager: { isRTL: false, allowRTL, forceRTL },
      reloadApp,
    });

    expect(changed).toBe(true);
    expect(allowRTL).toHaveBeenCalledWith(true);
    expect(forceRTL).toHaveBeenCalledWith(true);
    expect(reloadApp).toHaveBeenCalledOnce();
  });

  it("does not reload when native layout direction already matches", async () => {
    const forceRTL = vi.fn();
    const reloadApp = vi.fn(async () => undefined);

    const changed = await applyMobileLayoutDirection("rtl", {
      layoutDirectionManager: {
        isRTL: true,
        allowRTL: vi.fn(),
        forceRTL,
      },
      reloadApp,
    });

    expect(changed).toBe(false);
    expect(forceRTL).not.toHaveBeenCalled();
    expect(reloadApp).not.toHaveBeenCalled();
  });
});
