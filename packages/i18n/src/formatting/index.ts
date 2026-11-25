import type { RuntimeLocale } from "../core/locale";
import { durationUnitPatterns } from "./durationUnitPatterns";
export { getCalendarDateKey, resolveTimeZone } from "./calendar";

export type DateInput = Date | string | number;
export type PlainDateInput =
  string | Readonly<{ year: number; month: number; day: number }>;

export interface DurationFormatOptions {
  maxUnits?: 1 | 2 | 3;
  unitDisplay?: "long" | "short" | "narrow";
  /** Truncates smaller units and uses the selected unit for zero. */
  smallestUnit?: "minute" | "second";
}

export interface FileSizeFormatOptions {
  maximumFractionDigits?: number;
}

export interface LocaleFormatter {
  readonly locale: RuntimeLocale;
  formatInstant(value: DateInput, options?: Intl.DateTimeFormatOptions): string;
  formatCalendarDate(
    value: PlainDateInput,
    options?: Intl.DateTimeFormatOptions,
  ): string;
  formatNumber(value: number, options?: Intl.NumberFormatOptions): string;
  formatRelativeTime(
    value: number,
    unit: Intl.RelativeTimeFormatUnit,
    options?: Intl.RelativeTimeFormatOptions,
  ): string;
  formatList(
    values: readonly string[],
    options?: Intl.ListFormatOptions,
  ): string;
  formatDuration(seconds: number, options?: DurationFormatOptions): string;
  formatFileSize(bytes: number, options?: FileSizeFormatOptions): string;
  compare(left: string, right: string, options?: Intl.CollatorOptions): number;
}

interface ListFormatterLike {
  format(values: Iterable<string>): string;
}

const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();
const numberFormatters = new Map<string, Intl.NumberFormat>();
const relativeTimeFormatters = new Map<string, Intl.RelativeTimeFormat>();
const listFormatters = new Map<string, ListFormatterLike>();
const collators = new Map<string, Intl.Collator>();

function intlLocale(locale: RuntimeLocale): string {
  if (locale === "en-XA") return "en-US";
  if (locale === "ar-XB") return "ar";
  return locale;
}

function formatterKey(
  locale: RuntimeLocale,
  options: object | undefined,
): string {
  return `${locale}:${JSON.stringify(options ?? {})}`;
}

function cachedFormatter<T>(
  cache: Map<string, T>,
  key: string,
  create: () => T,
): T {
  const existing = cache.get(key);
  if (existing) return existing;
  const formatter = create();
  cache.set(key, formatter);
  return formatter;
}

function toValidDate(value: DateInput): Date | null {
  const date =
    value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function toPlainDate(value: PlainDateInput): Date | null {
  let year: number;
  let month: number;
  let day: number;

  if (typeof value === "string") {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
    if (!match) return null;
    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
  } else {
    ({ year, month, day } = value);
  }

  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }

  const date = new Date(Date.UTC(year, month - 1, day, 12));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

function getDateTimeFormatter(
  locale: RuntimeLocale,
  options?: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = formatterKey(locale, options);
  return cachedFormatter(
    dateTimeFormatters,
    key,
    () => new Intl.DateTimeFormat(intlLocale(locale), options),
  );
}

function getNumberFormatter(
  locale: RuntimeLocale,
  options?: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  const key = formatterKey(locale, options);
  return cachedFormatter(
    numberFormatters,
    key,
    () => new Intl.NumberFormat(intlLocale(locale), options),
  );
}

function getRelativeTimeFormatter(
  locale: RuntimeLocale,
  options?: Intl.RelativeTimeFormatOptions,
): Intl.RelativeTimeFormat {
  const key = formatterKey(locale, options);
  return cachedFormatter(
    relativeTimeFormatters,
    key,
    () => new Intl.RelativeTimeFormat(intlLocale(locale), options),
  );
}

const fallbackListConnectors = {
  en: { conjunction: "and", disjunction: "or" },
  es: { conjunction: "y", disjunction: "o" },
  pt: { conjunction: "e", disjunction: "ou" },
  fr: { conjunction: "et", disjunction: "ou" },
  de: { conjunction: "und", disjunction: "oder" },
  ru: { conjunction: "и", disjunction: "или" },
  ar: { conjunction: "و", disjunction: "أو" },
  hi: { conjunction: "और", disjunction: "या" },
  id: { conjunction: "dan", disjunction: "atau" },
  vi: { conjunction: "và", disjunction: "hoặc" },
  th: { conjunction: "และ", disjunction: "หรือ" },
  zh: { conjunction: "和", disjunction: "或" },
  ja: { conjunction: "", disjunction: "または" },
  ko: { conjunction: "및", disjunction: "또는" },
} as const;

type FallbackListLanguage = keyof typeof fallbackListConnectors;

function fallbackListLanguage(locale: RuntimeLocale): FallbackListLanguage {
  const language = intlLocale(locale).split("-")[0] as FallbackListLanguage;
  return language in fallbackListConnectors ? language : "en";
}

function formatListFallback(
  locale: RuntimeLocale,
  values: readonly string[],
  options?: Intl.ListFormatOptions,
): string {
  if (values.length === 0) return "";
  if (values.length === 1) return values[0] ?? "";

  const language = fallbackListLanguage(locale);
  if (options?.type === "unit") {
    const normalizedLocale = intlLocale(locale);
    const separator =
      normalizedLocale === "zh-CN"
        ? ""
        : ["zh", "ja", "ko", "ru", "th"].includes(language)
          ? " "
          : language === "ar"
            ? "، "
            : ", ";
    return values.join(separator);
  }

  const type = options?.type === "disjunction" ? "disjunction" : "conjunction";
  const connector = fallbackListConnectors[language][type];
  const last = values.at(-1) ?? "";

  if (language === "zh") {
    return `${values.slice(0, -1).join("、")}${connector}${last}`;
  }
  if (language === "ja") {
    if (type === "conjunction") return values.join("、");
    const separator = values.length > 2 ? "、または" : "または";
    return `${values.slice(0, -1).join("、")}${separator}${last}`;
  }
  if (language === "ar") {
    return values.join(type === "conjunction" ? " و" : " أو ");
  }
  if (language === "th" && type === "conjunction") {
    const separator = values.length > 2 ? " และ" : "และ";
    return `${values.slice(0, -1).join(" ")}${separator}${last}`;
  }

  const prefix = values.slice(0, -1).join(", ");
  const usesSerialComma =
    values.length > 2 &&
    (language === "en" ||
      language === "id" ||
      (language === "hi" && type === "conjunction"));
  return `${prefix}${usesSerialComma ? "," : ""} ${connector} ${last}`;
}

function getListFormatter(
  locale: RuntimeLocale,
  options?: Intl.ListFormatOptions,
): ListFormatterLike {
  const key = formatterKey(locale, options);
  return cachedFormatter(listFormatters, key, () => {
    const ListFormat = Intl.ListFormat;
    if (typeof ListFormat === "function") {
      try {
        return new ListFormat(intlLocale(locale), options);
      } catch {
        // Some native runtimes expose a partial constructor that still rejects
        // supported locales or options. Use the deterministic fallback below.
      }
    }
    return {
      format: (values) => formatListFallback(locale, [...values], options),
    };
  });
}

function getCollator(
  locale: RuntimeLocale,
  options?: Intl.CollatorOptions,
): Intl.Collator {
  const key = formatterKey(locale, options);
  return cachedFormatter(
    collators,
    key,
    () => new Intl.Collator(intlLocale(locale), options),
  );
}

// Duration components are nonnegative integers. Keep their bundled CLDR forms
// usable on Hermes runtimes that omit Intl.PluralRules as well as native units.
function durationPluralCategory(locale: RuntimeLocale, value: number): string {
  const PluralRules = Intl.PluralRules;
  if (typeof PluralRules === "function") {
    try {
      return new PluralRules(intlLocale(locale)).select(value);
    } catch {
      // Partial native constructors use the same integer cardinal rules below.
    }
  }
  const language = intlLocale(locale).split("-")[0];
  if (language === "ar") {
    if (value === 1) return "one";
    if (value === 2) return "two";
    if (value % 100 >= 3 && value % 100 <= 10) return "few";
    return "other";
  }
  if (language === "ru") {
    if (value % 10 === 1 && value % 100 !== 11) return "one";
    if (
      value % 10 >= 2 &&
      value % 10 <= 4 &&
      !(value % 100 >= 12 && value % 100 <= 14)
    )
      return "few";
    return "other";
  }
  if (["fr", "pt", "hi"].includes(language ?? ""))
    return value <= 1 ? "one" : "other";
  if (["en", "es", "de"].includes(language ?? ""))
    return value === 1 ? "one" : "other";
  return "other";
}

function formatUnit(
  locale: RuntimeLocale,
  value: number,
  unit: "hour" | "minute" | "second",
  unitDisplay: "long" | "short" | "narrow",
): string {
  const number = getNumberFormatter(locale, { maximumFractionDigits: 0 });
  // A native formatter may convert zero minutes to zero seconds without
  // changing the number. Use the bundled unit pattern for that case.
  if (value !== 0 || unit === "second") {
    try {
      const formatter = getNumberFormatter(locale, {
        style: "unit",
        unit,
        unitDisplay,
        maximumFractionDigits: 0,
      });
      const parts = formatter.formatToParts(value);
      const numericParts = (items: Intl.NumberFormatPart[]) =>
        items
          .filter((part) =>
            ["integer", "group", "decimal", "fraction"].includes(part.type),
          )
          .map((part) => part.value)
          .join("");
      const actual = numericParts(parts);
      // Some native formatters convert 1 hour to 3,600 seconds. A duration must
      // preserve the requested number/unit, not accept a different measurement.
      // CLDR legitimately omits numerals in some Arabic one/two long forms.
      if (
        parts.some((part) => part.type === "unit") &&
        (!actual || actual === numericParts(number.formatToParts(value)))
      )
        return formatter.format(value);
    } catch {
      // A partial native unit constructor/parts API uses the same bundled fallback.
    }
  }
  const patternLocale =
    locale === "en-XA" ? "en-US" : locale === "ar-XB" ? "ar" : locale;
  const patterns = durationUnitPatterns[patternLocale][unitDisplay][
    unit
  ] as Readonly<Record<string, string>>;
  const category = durationPluralCategory(locale, value);
  return (patterns[category] ?? patterns.other!).replace(
    "{value}",
    number.format(value),
  );
}

export function createLocaleFormatter(locale: RuntimeLocale): LocaleFormatter {
  return {
    locale,
    formatInstant(value, options = { dateStyle: "medium" }) {
      const date = toValidDate(value);
      return date ? getDateTimeFormatter(locale, options).format(date) : "";
    },
    formatCalendarDate(value, options = { dateStyle: "medium" }) {
      const date = toPlainDate(value);
      return date
        ? getDateTimeFormatter(locale, {
            ...options,
            timeZone: "UTC",
          }).format(date)
        : "";
    },
    formatNumber(value, options) {
      return Number.isFinite(value)
        ? getNumberFormatter(locale, options).format(value)
        : "";
    },
    formatRelativeTime(value, unit, options = { numeric: "auto" }) {
      return Number.isFinite(value)
        ? getRelativeTimeFormatter(locale, options).format(value, unit)
        : "";
    },
    formatList(values, options = { style: "long", type: "conjunction" }) {
      return getListFormatter(locale, options).format([...values]);
    },
    formatDuration(seconds, options = {}) {
      if (!Number.isFinite(seconds) || seconds < 0) return "";
      const minutePrecision = options.smallestUnit === "minute";
      const wholeSeconds = minutePrecision
        ? Math.floor(seconds)
        : Math.round(seconds);
      const parts = [
        [Math.floor(wholeSeconds / 3600), "hour"],
        [Math.floor((wholeSeconds % 3600) / 60), "minute"],
        [wholeSeconds % 60, "second"],
      ] as const;
      const visibleParts = minutePrecision ? parts.slice(0, 2) : parts;
      const firstNonZero = visibleParts.findIndex(([value]) => value > 0);
      const start =
        firstNonZero === -1 ? visibleParts.length - 1 : firstNonZero;
      const maxUnits = options.maxUnits ?? 2;
      const unitDisplay = options.unitDisplay ?? "short";
      const formatted = visibleParts
        .slice(start)
        .filter(([value], index) => value > 0 || index === 0)
        .slice(0, maxUnits)
        .map(([value, unit]) => formatUnit(locale, value, unit, unitDisplay));
      return getListFormatter(locale, {
        style: unitDisplay,
        type: "unit",
      }).format(formatted);
    },
    formatFileSize(bytes, options = {}) {
      if (!Number.isFinite(bytes) || bytes < 0) return "";
      const units = ["B", "KB", "MB", "GB", "TB"] as const;
      let value = bytes;
      let unitIndex = 0;
      while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex += 1;
      }
      const maximumFractionDigits =
        options.maximumFractionDigits ?? (unitIndex === 0 ? 0 : 1);
      return `${getNumberFormatter(locale, {
        maximumFractionDigits,
      }).format(value)} ${units[unitIndex]}`;
    },
    compare(left, right, options = { sensitivity: "base", numeric: true }) {
      return getCollator(locale, options).compare(left, right);
    },
  };
}
