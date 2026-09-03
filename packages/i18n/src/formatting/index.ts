import type { RuntimeLocale } from "../core/locale";

export type DateInput = Date | string | number;
export type PlainDateInput =
  string | Readonly<{ year: number; month: number; day: number }>;

export interface DurationFormatOptions {
  maxUnits?: 1 | 2 | 3;
  unitDisplay?: "long" | "short" | "narrow";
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

const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();
const numberFormatters = new Map<string, Intl.NumberFormat>();
const relativeTimeFormatters = new Map<string, Intl.RelativeTimeFormat>();
const listFormatters = new Map<string, Intl.ListFormat>();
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

function getListFormatter(
  locale: RuntimeLocale,
  options?: Intl.ListFormatOptions,
): Intl.ListFormat {
  const key = formatterKey(locale, options);
  return cachedFormatter(
    listFormatters,
    key,
    () => new Intl.ListFormat(intlLocale(locale), options),
  );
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

function formatUnit(
  locale: RuntimeLocale,
  value: number,
  unit: "hour" | "minute" | "second",
  unitDisplay: "long" | "short" | "narrow",
): string {
  return getNumberFormatter(locale, {
    style: "unit",
    unit,
    unitDisplay,
    maximumFractionDigits: 0,
  }).format(value);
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
      const rounded = Math.round(seconds);
      const parts = [
        [Math.floor(rounded / 3600), "hour"],
        [Math.floor((rounded % 3600) / 60), "minute"],
        [rounded % 60, "second"],
      ] as const;
      const firstNonZero = parts.findIndex(([value]) => value > 0);
      const start = firstNonZero === -1 ? parts.length - 1 : firstNonZero;
      const maxUnits = options.maxUnits ?? 2;
      const unitDisplay = options.unitDisplay ?? "short";
      const formatted = parts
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
