import { describe, expect, it, vi } from "vitest";
import type { RuntimeLocale } from "../core/locale";
import { createLocaleFormatter } from "./index";

const locales: RuntimeLocale[] = [
  "en-US",
  "zh-CN",
  "zh-TW",
  "ja-JP",
  "ko-KR",
  "es-419",
  "pt-BR",
  "fr-FR",
  "de-DE",
  "ru-RU",
  "ar-SA",
  "hi-IN",
  "id-ID",
  "vi-VN",
  "th-TH",
  "en-XA",
  "ar-XB",
];
const styles = ["long", "short", "narrow"] as const;
const durations = [
  0,
  1,
  2,
  5,
  60,
  120,
  300,
  3600,
  3720,
  7565,
  11 * 3600,
  21 * 3600,
  24 * 3600,
  25 * 3600,
  101 * 3600,
  1_000_000 * 3600,
];

describe("native duration unit integrity", () => {
  it.each([
    "converted",
    "unsupported",
    "missing-parts",
    "missing-plurals",
    "broken-plurals",
  ] as const)(
    "preserves bundled locale/plural forms when native Intl is %s",
    async (failure) => {
      const expected = locales.flatMap((locale) =>
        styles.flatMap((unitDisplay) =>
          durations.map((seconds) => ({
            locale,
            unitDisplay,
            seconds,
            value: createLocaleFormatter(locale).formatDuration(seconds, {
              unitDisplay,
              maxUnits: 3,
            }),
          })),
        ),
      );
      const Original = Intl.NumberFormat;
      const descriptor = Object.getOwnPropertyDescriptor(Intl, "NumberFormat")!;
      const pluralDescriptor = Object.getOwnPropertyDescriptor(
        Intl,
        "PluralRules",
      )!;
      const unitFailure =
        failure === "missing-plurals" || failure === "broken-plurals"
          ? "unsupported"
          : failure;
      class PartialNativeNumberFormat {
        private readonly original: Intl.NumberFormat;
        private readonly factor: number;
        private readonly isUnit: boolean;
        constructor(
          locale?: Intl.LocalesArgument,
          options?: Intl.NumberFormatOptions,
        ) {
          if (unitFailure === "unsupported" && options?.style === "unit")
            throw new RangeError("Native time units unsupported");
          const converted =
            unitFailure === "converted" && options?.style === "unit";
          this.original = new Original(
            locale,
            converted ? { ...options, unit: "second" } : options,
          );
          this.factor =
            converted && options?.unit === "hour"
              ? 3600
              : converted && options?.unit === "minute"
                ? 60
                : 1;
          this.isUnit = options?.style === "unit";
        }
        format(value: number | bigint | string) {
          return this.original.format(Number(value) * this.factor);
        }
        formatToParts(value?: number | bigint | string) {
          if (unitFailure === "missing-parts" && this.isUnit)
            throw new TypeError("Native unit parts unavailable");
          return this.original.formatToParts(Number(value ?? 0) * this.factor);
        }
      }
      Object.defineProperty(Intl, "NumberFormat", {
        configurable: true,
        value: PartialNativeNumberFormat,
      });
      if (failure === "missing-plurals" || failure === "broken-plurals")
        Object.defineProperty(Intl, "PluralRules", {
          configurable: true,
          value:
            failure === "missing-plurals"
              ? undefined
              : class {
                  constructor() {
                    throw new TypeError("Native plural rules unavailable");
                  }
                },
        });
      try {
        vi.resetModules();
        const native = await import("./index");
        for (const entry of expected) {
          expect(
            native
              .createLocaleFormatter(entry.locale)
              .formatDuration(entry.seconds, {
                unitDisplay: entry.unitDisplay,
                maxUnits: 3,
              }),
            `${entry.locale}/${entry.unitDisplay}/${entry.seconds}`,
          ).toBe(entry.value);
        }
        expect(native.createLocaleFormatter("en-US").formatDuration(3720)).toBe(
          "1 hr, 2 min",
        );
        expect(
          native.createLocaleFormatter("en-US").formatDuration(0, {
            smallestUnit: "minute",
            unitDisplay: "narrow",
          }),
        ).toBe("0m");
        expect(native.createLocaleFormatter("en-US").formatNumber(3600)).toBe(
          "3,600",
        );
      } finally {
        Object.defineProperty(Intl, "NumberFormat", descriptor);
        Object.defineProperty(Intl, "PluralRules", pluralDescriptor);
        vi.resetModules();
      }
    },
  );
});
