// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";

import { UI_LOCALE_BOOTSTRAP_STORAGE_KEY } from "@lumoralingo/i18n";
import { WEB_SETTINGS_STORAGE_KEY } from "../theme";
import {
  initializeWebI18n,
  readWebUiLocalePreference,
  resetWebI18nForTests,
  synchronizeWebUiLocale,
} from "./webI18n";

describe("web i18n bootstrap", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.lang = "en";
    document.documentElement.dir = "";
    document.title = "";
    document
      .querySelectorAll('meta[name="description"], link[rel="manifest"]')
      .forEach((element) => element.remove());
    resetWebI18nForTests();
  });

  it("prefers the dedicated first-paint mirror", () => {
    localStorage.setItem(
      WEB_SETTINGS_STORAGE_KEY,
      JSON.stringify({ uiLocalePreference: "en-US" }),
    );
    localStorage.setItem(UI_LOCALE_BOOTSTRAP_STORAGE_KEY, "zh-CN");

    expect(readWebUiLocalePreference()).toBe("zh-CN");
  });

  it("migrates the existing settings snapshot into the mirror", async () => {
    localStorage.setItem(
      WEB_SETTINGS_STORAGE_KEY,
      JSON.stringify({ uiLocalePreference: "zh-CN" }),
    );

    const { runtime, resolution } = await initializeWebI18n({
      preferredLanguages: ["en-US"],
    });

    expect(resolution).toMatchObject({
      preference: "zh-CN",
      locale: "zh-CN",
      direction: "ltr",
    });
    expect(runtime.t("common:actions.retry")).toBe("重试");
    expect(localStorage.getItem(UI_LOCALE_BOOTSTRAP_STORAGE_KEY)).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(document.documentElement.dir).toBe("ltr");
    expect(
      document.querySelector('link[rel="manifest"]')?.getAttribute("href"),
    ).toBe("/manifest.zh-CN.webmanifest");
    expect(
      document
        .querySelector('meta[name="description"]')
        ?.getAttribute("content"),
    ).toContain("英语学习平台");
  });

  it("loads Traditional Chinese as an independent locale", async () => {
    const { runtime, resolution } = await initializeWebI18n({
      preferredLanguages: ["zh-TW"],
    });

    expect(resolution.locale).toBe("zh-TW");
    expect(document.documentElement.lang).toBe("zh-TW");
    expect(runtime.t("common:actions.retry")).toBe("重試");
  });

  it("applies Arabic language and direction before rendering", async () => {
    const { resolution } = await initializeWebI18n({
      preference: "ar-SA",
    });

    expect(resolution.direction).toBe("rtl");
    expect(document.documentElement.lang).toBe("ar-SA");
    expect(document.documentElement.dir).toBe("rtl");
    expect(
      document.querySelector('link[rel="manifest"]')?.getAttribute("href"),
    ).toBe("/manifest.ar-SA.webmanifest");
  });

  it("keeps the latest selection when reverting during a catalog load", async () => {
    const { runtime } = await initializeWebI18n({ preference: "en-US" });

    const earlier = synchronizeWebUiLocale("zh-CN");
    await synchronizeWebUiLocale("en-US");
    await earlier;

    expect(runtime.locale).toBe("en-US");
    expect(runtime.t("common:actions.retry")).toBe("Try again");
    expect(localStorage.getItem(UI_LOCALE_BOOTSTRAP_STORAGE_KEY)).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");
    expect(
      document.querySelector('link[rel="manifest"]')?.getAttribute("href"),
    ).toBe("/manifest.en-US.webmanifest");
  });

  it("re-resolves system preference when platform languages change", async () => {
    await initializeWebI18n({ preferredLanguages: ["en-US"] });

    const resolution = await synchronizeWebUiLocale("system", {
      preferredLanguages: ["zh-Hans-CN", "en-US"],
    });

    expect(resolution.locale).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(document.title).toBe("LumoraLingo");
  });
});
