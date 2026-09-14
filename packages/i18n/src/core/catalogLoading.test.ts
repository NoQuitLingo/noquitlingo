import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResourceLanguage } from "i18next";
import * as catalogs from "../catalogLoaders";
import { createI18nRuntime, getI18nextInstance } from "./runtime";

const deferred = () => {
  let resolve!: (catalog: ResourceLanguage) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<ResourceLanguage>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};

afterEach(() => vi.restoreAllMocks());

describe("bundled locale admission", () => {
  it("keeps the current language until the requested catalog is available", async () => {
    const load = vi.spyOn(catalogs, "loadBundledLocale");
    const runtime = await createI18nRuntime();
    const pending = deferred();
    load.mockReturnValueOnce(pending.promise);
    const changing = runtime.changeLocale("fr-FR");
    expect(runtime.locale).toBe("en-US");
    expect(runtime.t("common:actions.retry")).toBe("Try again");
    pending.resolve({ common: { actions: { retry: "Réessayer" } } });
    await changing;
    expect(runtime.locale).toBe("fr-FR");
    expect(runtime.t("common:actions.retry")).toBe("Réessayer");
  });

  it("does not apply an earlier catalog after a newer locale choice", async () => {
    const load = vi.spyOn(catalogs, "loadBundledLocale");
    const runtime = await createI18nRuntime();
    const first = deferred(),
      second = deferred();
    load.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const french = runtime.changeLocale("fr-FR");
    const arabic = runtime.changeLocale("ar-SA");
    second.resolve({ common: { actions: { retry: "أعد المحاولة" } } });
    await arabic;
    first.resolve({ common: { actions: { retry: "Réessayer" } } });
    await french;
    expect(runtime.locale).toBe("ar-SA");
    expect(runtime.direction).toBe("rtl");
    expect(getI18nextInstance(runtime).language).toBe("ar-SA");
    expect(runtime.t("common:actions.retry")).toBe("أعد المحاولة");
  });

  it("retains the previous locale on a failed load and allows a retry", async () => {
    const load = vi.spyOn(catalogs, "loadBundledLocale");
    const runtime = await createI18nRuntime();
    load.mockClear().mockRejectedValueOnce(new Error("catalog unavailable"));
    await expect(runtime.changeLocale("ja-JP")).rejects.toThrow(
      "catalog unavailable",
    );
    expect(runtime.locale).toBe("en-US");
    expect(runtime.t("common:actions.retry")).toBe("Try again");
    await runtime.changeLocale("ja-JP");
    expect(runtime.locale).toBe("ja-JP");
    expect(runtime.t("common:actions.retry")).not.toBe("Try again");
    await runtime.changeLocale("en-US");
    await runtime.changeLocale("ja-JP");
    expect(load).toHaveBeenCalledTimes(2);
  });
});
