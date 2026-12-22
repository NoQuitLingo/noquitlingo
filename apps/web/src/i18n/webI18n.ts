import {
  DEFAULT_UI_LOCALE_PREFERENCE,
  UI_LOCALE_BOOTSTRAP_STORAGE_KEY,
  createI18nRuntime,
  isUiLocalePreference,
  resolveUiLocale,
  writeStoredUiLocalePreference,
  type I18nRuntime,
  type LocaleResolution,
  type UiLocalePreference,
  type UiLocalePreferenceStorage,
} from "@noquitlingo/i18n";

import { WEB_SETTINGS_STORAGE_KEY } from "../theme";

const MANIFEST_REL = "manifest";

interface WebLocaleEnvironment {
  preference?: unknown;
  storage?: UiLocalePreferenceStorage | null;
  preferredLanguages?: readonly string[];
  document?: Document | null;
}

let webI18nRuntime: I18nRuntime | null = null;

function resolveStorage(
  storage?: UiLocalePreferenceStorage | null,
): UiLocalePreferenceStorage | null {
  if (storage !== undefined) return storage;
  return typeof window === "undefined" ? null : window.localStorage;
}

export function readWebPreferredLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    return navigator.languages;
  }
  return navigator.language ? [navigator.language] : [];
}

export function readWebUiLocalePreference(
  storage = resolveStorage(),
): UiLocalePreference {
  if (!storage) return DEFAULT_UI_LOCALE_PREFERENCE;

  try {
    const bootstrapValue = storage.getItem(UI_LOCALE_BOOTSTRAP_STORAGE_KEY);
    if (isUiLocalePreference(bootstrapValue)) return bootstrapValue;

    const legacySettings = storage.getItem(WEB_SETTINGS_STORAGE_KEY);
    if (!legacySettings) return DEFAULT_UI_LOCALE_PREFERENCE;
    const parsed = JSON.parse(legacySettings) as {
      uiLocalePreference?: unknown;
    };
    return isUiLocalePreference(parsed.uiLocalePreference)
      ? parsed.uiLocalePreference
      : DEFAULT_UI_LOCALE_PREFERENCE;
  } catch {
    return DEFAULT_UI_LOCALE_PREFERENCE;
  }
}

export function resolveWebUiLocale(
  preference: unknown,
  preferredLanguages: readonly string[] = readWebPreferredLanguages(),
): LocaleResolution {
  return resolveUiLocale({ preference, preferredLanguages });
}

export function applyWebLocaleMetadata(
  runtime: I18nRuntime,
  documentRef: Document | null = typeof document === "undefined"
    ? null
    : document,
  includeManifest = true,
): void {
  if (!documentRef) return;

  const root = documentRef.documentElement;
  root.lang = runtime.locale;
  root.dir = runtime.direction;
  documentRef.title = runtime.t("common:appMetadata.title");

  let description = documentRef.querySelector<HTMLMetaElement>(
    'meta[name="description"]',
  );
  if (!description) {
    description = documentRef.createElement("meta");
    description.name = "description";
    documentRef.head.append(description);
  }
  description.content = runtime.t("common:appMetadata.description");
  if (!includeManifest) return;

  let manifest = documentRef.querySelector<HTMLLinkElement>(
    `link[rel="${MANIFEST_REL}"]`,
  );
  if (!manifest) {
    manifest = documentRef.createElement("link");
    manifest.rel = MANIFEST_REL;
    documentRef.head.append(manifest);
  }
  manifest.href = `/manifest.${runtime.locale}.webmanifest`;
}

export async function initializeWebI18n({
  preference: requestedPreference,
  storage = resolveStorage(),
  preferredLanguages = readWebPreferredLanguages(),
  document: documentRef = typeof document === "undefined" ? null : document,
  includeManifest = true,
}: WebLocaleEnvironment & { includeManifest?: boolean } = {}): Promise<{
  runtime: I18nRuntime;
  resolution: LocaleResolution;
}> {
  const preference = requestedPreference ?? readWebUiLocalePreference(storage);
  const resolution = resolveWebUiLocale(preference, preferredLanguages);
  const runtime = await createI18nRuntime({ locale: resolution.locale });
  webI18nRuntime = runtime;
  writeStoredUiLocalePreference(storage, resolution.preference);
  applyWebLocaleMetadata(runtime, documentRef, includeManifest);
  return { runtime, resolution };
}

export async function synchronizeWebUiLocale(
  preference: unknown,
  {
    storage = resolveStorage(),
    preferredLanguages = readWebPreferredLanguages(),
    document: documentRef = typeof document === "undefined" ? null : document,
  }: WebLocaleEnvironment = {},
): Promise<LocaleResolution> {
  const normalizedPreference = writeStoredUiLocalePreference(
    storage,
    preference,
  );
  const resolution = resolveWebUiLocale(
    normalizedPreference,
    preferredLanguages,
  );
  if (!webI18nRuntime) {
    webI18nRuntime = await createI18nRuntime({ locale: resolution.locale });
  } else {
    // Even the current locale must supersede an earlier catalog load. The
    // runtime owns that request ordering; skipping this call can restore stale
    // chrome after the latest preference has already been persisted.
    await webI18nRuntime.changeLocale(resolution.locale);
  }
  applyWebLocaleMetadata(webI18nRuntime, documentRef);
  return resolution;
}

export function getWebI18nRuntime(): I18nRuntime {
  if (!webI18nRuntime) {
    throw new Error("Web i18n runtime has not been initialized.");
  }
  return webI18nRuntime;
}

export function resetWebI18nForTests(): void {
  webI18nRuntime = null;
}
