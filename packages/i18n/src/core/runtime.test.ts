import { describe, expect, it } from "vitest";

import { message } from "./messageDescriptor";
import { getTextDirection, SUPPORTED_UI_LOCALES } from "./locale";
import { createI18nRuntime, getI18nextInstance } from "./runtime";

describe("i18n runtime", () => {
  it.each(SUPPORTED_UI_LOCALES)(
    "loads the complete %s catalog through the runtime registry",
    async (locale) => {
      const runtime = await createI18nRuntime({ locale });

      expect(runtime.locale).toBe(locale);
      expect(runtime.direction).toBe(getTextDirection(locale));
      expect(runtime.t("common:actions.retry")).not.toBe(
        "common:actions.retry",
      );
      expect(runtime.t("common:itemsSelected", { count: 2 })).not.toBe(
        "common:itemsSelected",
      );
    },
  );

  it("translates typed messages and locale-specific plurals", async () => {
    const runtime = await createI18nRuntime({ locale: "en-US" });

    expect(runtime.t("common:actions.retry")).toBe("Try again");
    expect(runtime.t("common:itemsSelected", { count: 1 })).toBe(
      "1 item selected",
    );
    expect(runtime.t("common:itemsSelected", { count: 2 })).toBe(
      "2 items selected",
    );

    await runtime.changeLocale("zh-CN");

    expect(runtime.locale).toBe("zh-CN");
    expect(runtime.t("common:itemsSelected", { count: 2 })).toBe("已选择 2 项");
    expect(runtime.formatMessage(message("errors:connection.title"))).toBe(
      "网络连接异常",
    );
  });

  it("keeps skipped-file counts readable without native plural rules", async () => {
    const pluralRules = Object.getOwnPropertyDescriptor(Intl, "PluralRules")!;
    Object.defineProperty(Intl, "PluralRules", { value: undefined });
    try {
      const arabic = await createI18nRuntime({ locale: "ar-SA" });
      const russian = await createI18nRuntime({ locale: "ru-RU" });
      expect(
        arabic.t("sources:uploads.destination.unsupportedSkipped", {
          count: 3,
          formattedCount: "٣",
        }),
      ).toBe("تم تخطّي ملفات غير مدعومة: ٣");
      expect(
        russian.t("sources:uploads.destination.unsupportedSkipped", {
          count: 3,
          formattedCount: "3",
        }),
      ).toBe("Пропущено неподдерживаемых файлов: 3");
    } finally {
      Object.defineProperty(Intl, "PluralRules", pluralRules);
    }
  });

  it("resolves nested descriptors at the presentation boundary", async () => {
    const runtime = await createI18nRuntime({ locale: "en-US" });
    const descriptor = message("activity:recent.podcast.favoriteAdded", {
      target: message("activity:entities.podcast.titled", {
        title: "The Daily English Brief",
      }),
    });

    expect(runtime.formatMessage(descriptor)).toBe(
      "Added Podcast “The Daily English Brief” to favorites",
    );

    await runtime.changeLocale("zh-CN");
    expect(runtime.formatMessage(descriptor)).toBe(
      "收藏了 Podcast《The Daily English Brief》",
    );
  });

  it("initializes only the selected catalog and English fallback", async () => {
    const english = await createI18nRuntime({ locale: "en-US" });
    expect(Object.keys(getI18nextInstance(english).store.data)).toEqual([
      "en-US",
    ]);
    const chinese = await createI18nRuntime({ locale: "zh-CN" });
    expect(Object.keys(getI18nextInstance(chinese).store.data).sort()).toEqual([
      "en-US",
      "zh-CN",
    ]);
    await english.changeLocale("ar-SA");
    expect(english.direction).toBe("rtl");
    expect(english.t("common:actions.retry")).not.toBe("Try again");
    expect(Object.keys(getI18nextInstance(english).store.data).sort()).toEqual([
      "ar-SA",
      "en-US",
    ]);
    expect(Object.keys(getI18nextInstance(chinese).store.data).sort()).toEqual([
      "en-US",
      "zh-CN",
    ]);
  });

  it("keeps runtime instances isolated", async () => {
    const english = await createI18nRuntime({ locale: "en-US" });
    const chinese = await createI18nRuntime({ locale: "zh-CN" });

    expect(english.t("common:actions.close")).toBe("Close");
    expect(chinese.t("common:actions.close")).toBe("关闭");
  });
});
