import { beforeEach, describe, expect, it, vi } from "vitest";

import { UI_LOCALE_BOOTSTRAP_STORAGE_KEY } from "@noquitlingo/i18n";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US" }],
}));

import {
  applyMobileLayoutDirection,
  getMobileI18nRuntime,
  initializeMobileI18n,
  MOBILE_LAYOUT_DIRECTION_RESTART_STORAGE_KEY,
  MobileLayoutDirectionRestartError,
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

function createNativeDirectionHarness(systemRtl: boolean) {
  let allowRtl = true;
  let forceRtl = false;
  return {
    // RN captures isRTL once per JS runtime; preference setters do not change it.
    createRuntimeManager: () => ({
      isRTL: forceRtl || (allowRtl && systemRtl),
      allowRTL: vi.fn((value: boolean) => {
        allowRtl = value;
      }),
      forceRTL: vi.fn((value: boolean) => {
        forceRtl = value;
      }),
    }),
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

  it("keeps the newest locale and direction when a rapid Arabic choice is cancelled by English", async () => {
    const storage = createStorage({
      [UI_LOCALE_BOOTSTRAP_STORAGE_KEY]: "en-US",
    });
    const native = createNativeDirectionHarness(false);
    const manager = native.createRuntimeManager();
    const reloadApp = vi.fn(async () => undefined);
    await initializeMobileI18n({
      storage,
      layoutDirectionManager: manager,
      reloadApp,
    });
    let current = true;
    const older = synchronizeMobileUiLocale("ar-SA", {
      storage,
      layoutDirectionManager: manager,
      reloadApp,
      isCurrent: () => current,
    });
    current = false;
    await synchronizeMobileUiLocale("en-US", {
      storage,
      layoutDirectionManager: manager,
      reloadApp,
    });
    await older;
    expect(getMobileI18nRuntime().locale).toBe("en-US");
    expect(storage.getItem(UI_LOCALE_BOOTSTRAP_STORAGE_KEY)).toBe("en-US");
    expect(manager.forceRTL).toHaveBeenLastCalledWith(false);
    expect(reloadApp).not.toHaveBeenCalled();
  });

  it("persists RTL preference and reloads when native layout direction changes", async () => {
    const forceRTL = vi.fn();
    const allowRTL = vi.fn();
    const reloadApp = vi.fn(async () => undefined);

    const changed = await applyMobileLayoutDirection("rtl", {
      storage: createStorage(),
      layoutDirectionManager: { isRTL: false, allowRTL, forceRTL },
      reloadApp,
    });

    expect(changed).toBe(true);
    expect(allowRTL).toHaveBeenCalledWith(true);
    expect(forceRTL).toHaveBeenCalledWith(true);
    expect(reloadApp).toHaveBeenCalledOnce();
  });

  it("does not repeatedly reload a persisted Arabic cold bootstrap when native direction stays LTR", async () => {
    const storage = createStorage({
      [UI_LOCALE_BOOTSTRAP_STORAGE_KEY]: "ar-SA",
    });
    const reloadApp = vi.fn(async () => undefined);
    const layoutDirectionManager = {
      isRTL: false,
      allowRTL: vi.fn(),
      forceRTL: vi.fn(),
    };

    await initializeMobileI18n({ storage, layoutDirectionManager, reloadApp });
    // A ReactHost reload creates a fresh JS module, not a new app-data store.
    for (let attempt = 0; attempt < 3; attempt++) {
      resetMobileI18nForTests();
      await expect(
        initializeMobileI18n({
          storage,
          layoutDirectionManager,
          reloadApp,
        }),
      ).rejects.toMatchObject({
        code: "MOBILE_LAYOUT_DIRECTION_RESTART_NOT_APPLIED",
        direction: "rtl",
      });
    }

    expect(reloadApp).toHaveBeenCalledTimes(1);
    expect(storage.values.get(UI_LOCALE_BOOTSTRAP_STORAGE_KEY)).toBe("ar-SA");
  });

  it("acknowledges persisted Arabic after a native reload and preserves account/local data", async () => {
    const retained = {
      "account-registry": "opaque-account-fixture",
      "local-outbox": "opaque-outbox-fixture",
      "lumoralingo-settings": JSON.stringify({
        state: { uiLocalePreference: "ar-SA", explanationLocale: "zh-CN" },
      }),
    };
    const storage = createStorage(retained);
    const native = createNativeDirectionHarness(false);
    const reloadApp = vi.fn(async () => undefined);
    await initializeMobileI18n({
      storage,
      layoutDirectionManager: native.createRuntimeManager(),
      reloadApp,
    });
    expect(
      storage.values.get(MOBILE_LAYOUT_DIRECTION_RESTART_STORAGE_KEY),
    ).toBe("rtl");

    resetMobileI18nForTests();
    const { resolution, runtime } = await initializeMobileI18n({
      storage,
      layoutDirectionManager: native.createRuntimeManager(),
      reloadApp,
    });

    expect(resolution).toMatchObject({ locale: "ar-SA", direction: "rtl" });
    expect(runtime.locale).toBe("ar-SA");
    expect(native.createRuntimeManager().isRTL).toBe(true);
    expect(reloadApp).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(storage.values)).toEqual({
      ...retained,
      [UI_LOCALE_BOOTSTRAP_STORAGE_KEY]: "ar-SA",
    });
  });

  it("switches RTL to explicit LTR even on an Arabic system and preserves it on cold launch", async () => {
    const storage = createStorage({
      [UI_LOCALE_BOOTSTRAP_STORAGE_KEY]: "ar-SA",
    });
    const native = createNativeDirectionHarness(true);
    const reloadApp = vi.fn(async () => undefined);
    const rtlManager = native.createRuntimeManager();
    await initializeMobileI18n({
      storage,
      layoutDirectionManager: rtlManager,
      reloadApp,
    });
    await synchronizeMobileUiLocale("en-US", {
      storage,
      preferredLanguages: ["ar-SA"],
      layoutDirectionManager: rtlManager,
      reloadApp,
    });
    expect(rtlManager.allowRTL).toHaveBeenLastCalledWith(false);
    expect(rtlManager.forceRTL).toHaveBeenLastCalledWith(false);

    resetMobileI18nForTests();
    const { resolution } = await initializeMobileI18n({
      storage,
      preferredLanguages: ["ar-SA"],
      layoutDirectionManager: native.createRuntimeManager(),
      reloadApp,
    });
    expect(resolution).toMatchObject({ locale: "en-US", direction: "ltr" });
    expect(native.createRuntimeManager().isRTL).toBe(false);
    expect(reloadApp).toHaveBeenCalledTimes(1);
    expect(
      storage.values.get(MOBILE_LAYOUT_DIRECTION_RESTART_STORAGE_KEY),
    ).toBeUndefined();
  });

  it("applies repeated Preferences LTR/RTL changes with one reload per direction transition", async () => {
    const storage = createStorage({
      [UI_LOCALE_BOOTSTRAP_STORAGE_KEY]: "en-US",
      "account-registry": "retained-account-fixture",
    });
    const native = createNativeDirectionHarness(false);
    const reloadApp = vi.fn(async () => undefined);
    let manager = native.createRuntimeManager();
    await initializeMobileI18n({
      storage,
      layoutDirectionManager: manager,
      reloadApp,
    });
    for (const preference of ["ar-SA", "en-US", "ar-SA"] as const) {
      const resolution = await synchronizeMobileUiLocale(preference, {
        storage,
        layoutDirectionManager: manager,
        reloadApp,
      });
      expect(resolution.direction).toBe(preference === "ar-SA" ? "rtl" : "ltr");
      expect(storage.values.get(UI_LOCALE_BOOTSTRAP_STORAGE_KEY)).toBe(
        preference,
      );
      resetMobileI18nForTests();
      manager = native.createRuntimeManager();
      await initializeMobileI18n({
        storage,
        layoutDirectionManager: manager,
        reloadApp,
      });
      expect(manager.isRTL).toBe(preference === "ar-SA");
      expect(
        storage.values.get(MOBILE_LAYOUT_DIRECTION_RESTART_STORAGE_KEY),
      ).toBeUndefined();
    }
    expect(reloadApp).toHaveBeenCalledTimes(3);
    expect(storage.values.get("account-registry")).toBe(
      "retained-account-fixture",
    );
  });

  it("coalesces synchronizations before teardown without hiding a direction change", async () => {
    const storage = createStorage();
    const native = createNativeDirectionHarness(false);
    const layoutDirectionManager = native.createRuntimeManager();
    const reloadApp = vi.fn(async () => undefined);
    await applyMobileLayoutDirection("rtl", {
      storage,
      layoutDirectionManager,
      reloadApp,
    });
    await applyMobileLayoutDirection("rtl", {
      storage,
      layoutDirectionManager,
      reloadApp,
    });
    await applyMobileLayoutDirection("ltr", {
      storage,
      layoutDirectionManager,
      reloadApp,
    });
    expect(reloadApp).toHaveBeenCalledTimes(1);
    expect(
      storage.values.get(MOBILE_LAYOUT_DIRECTION_RESTART_STORAGE_KEY),
    ).toBe("ltr");
    expect(layoutDirectionManager.forceRTL).toHaveBeenLastCalledWith(false);

    resetMobileI18nForTests();
    await applyMobileLayoutDirection("ltr", {
      storage,
      layoutDirectionManager: native.createRuntimeManager(),
      reloadApp,
    });
    expect(reloadApp).toHaveBeenCalledTimes(1);
    expect(
      storage.values.get(MOBILE_LAYOUT_DIRECTION_RESTART_STORAGE_KEY),
    ).toBeUndefined();
  });

  it("propagates rejected reloads and releases the guard for an explicit retry", async () => {
    const storage = createStorage();
    const layoutDirectionManager = {
      isRTL: false,
      allowRTL: vi.fn(),
      forceRTL: vi.fn(),
    };
    const error = new Error("reload rejected");
    const reloadApp = vi
      .fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValue(undefined);
    await expect(
      applyMobileLayoutDirection("rtl", {
        storage,
        layoutDirectionManager,
        reloadApp,
      }),
    ).rejects.toBe(error);
    expect(
      storage.values.get(MOBILE_LAYOUT_DIRECTION_RESTART_STORAGE_KEY),
    ).toBeUndefined();
    await expect(
      applyMobileLayoutDirection("rtl", {
        storage,
        layoutDirectionManager,
        reloadApp,
      }),
    ).resolves.toBe(true);
    expect(reloadApp).toHaveBeenCalledTimes(2);
  });

  it("reports an unapplied LTR restart instead of looping on an Arabic system", async () => {
    const storage = createStorage({
      [MOBILE_LAYOUT_DIRECTION_RESTART_STORAGE_KEY]: "ltr",
    });
    const reloadApp = vi.fn(async () => undefined);
    await expect(
      applyMobileLayoutDirection("ltr", {
        storage,
        layoutDirectionManager: {
          isRTL: true,
          allowRTL: vi.fn(),
          forceRTL: vi.fn(),
        },
        reloadApp,
      }),
    ).rejects.toBeInstanceOf(MobileLayoutDirectionRestartError);
    expect(reloadApp).not.toHaveBeenCalled();
  });

  it("does not reload when native layout direction already matches", async () => {
    const forceRTL = vi.fn();
    const reloadApp = vi.fn(async () => undefined);

    const changed = await applyMobileLayoutDirection("rtl", {
      storage: createStorage(),
      layoutDirectionManager: {
        isRTL: true,
        allowRTL: vi.fn(),
        forceRTL,
      },
      reloadApp,
    });

    expect(changed).toBe(false);
    expect(forceRTL).toHaveBeenCalledWith(true);
    expect(reloadApp).not.toHaveBeenCalled();
  });
});
