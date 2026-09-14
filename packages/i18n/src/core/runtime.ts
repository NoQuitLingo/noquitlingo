import i18next, {
  type i18n,
  type InitOptions,
  type Resource,
  type ResourceLanguage,
} from "i18next";

import {
  loadBundledLocale,
  DEFAULT_NAMESPACE,
  MESSAGE_NAMESPACES,
} from "../catalogLoaders";
import type { MessageKey } from "../generated/message-keys";
import { createLocaleFormatter, type LocaleFormatter } from "../formatting";
import {
  isMessageDescriptor,
  type MessageDescriptor,
  type MessageValue,
  type MessageValues,
} from "./messageDescriptor";
import {
  DEFAULT_UI_LOCALE,
  SUPPORTED_UI_LOCALES,
  getTextDirection,
  isSupportedUiLocale,
  type RuntimeLocale,
  type SupportedUiLocale,
  type TextDirection,
} from "./locale";

export interface I18nRuntime {
  readonly locale: RuntimeLocale;
  readonly direction: TextDirection;
  readonly formatter: LocaleFormatter;
  t(id: MessageKey, values?: MessageValues): string;
  formatMessage(descriptor: MessageDescriptor): string;
  changeLocale(locale: SupportedUiLocale): Promise<void>;
}

interface RuntimeImplementation extends I18nRuntime {
  readonly instance: i18n;
}

interface CreateRuntimeOptions {
  locale?: RuntimeLocale;
  resources?: Resource;
  supportedLocales?: readonly RuntimeLocale[];
  fallbackLocale?: SupportedUiLocale;
  onMissingKey?: (locale: string, namespace: string, key: string) => void;
}

class I18nRuntimeImplementation implements RuntimeImplementation {
  private currentFormatter: LocaleFormatter;
  private localeRequest = 0;

  constructor(
    readonly instance: i18n,
    private currentLocale: RuntimeLocale,
    private readonly loadLocale?: (
      locale: SupportedUiLocale,
    ) => Promise<ResourceLanguage>,
  ) {
    this.currentFormatter = createLocaleFormatter(currentLocale);
  }

  get locale(): RuntimeLocale {
    return this.currentLocale;
  }

  get direction(): TextDirection {
    return getTextDirection(this.currentLocale);
  }

  get formatter(): LocaleFormatter {
    return this.currentFormatter;
  }

  private resolveMessageValue(value: MessageValue): unknown {
    return isMessageDescriptor(value) ? this.formatMessage(value) : value;
  }

  t(id: MessageKey, values?: MessageValues): string {
    const resolvedValues = values
      ? Object.fromEntries(
          Object.entries(values).map(([key, value]) => [
            key,
            this.resolveMessageValue(value),
          ]),
        )
      : undefined;
    return this.instance.t(id, resolvedValues);
  }

  formatMessage(descriptor: MessageDescriptor): string {
    return this.t(descriptor.id, descriptor.values);
  }

  async changeLocale(locale: SupportedUiLocale): Promise<void> {
    if (!isSupportedUiLocale(locale)) {
      throw new TypeError(`Unsupported UI locale: ${String(locale)}`);
    }
    const request = ++this.localeRequest;
    if (
      this.loadLocale &&
      !this.instance.hasResourceBundle(locale, DEFAULT_NAMESPACE)
    ) {
      const catalog = await this.loadLocale(locale);
      if (request !== this.localeRequest) return;
      for (const [namespace, messages] of Object.entries(catalog)) {
        this.instance.addResourceBundle(locale, namespace, messages);
      }
    }
    await this.instance.changeLanguage(locale);
    if (request !== this.localeRequest) return;
    this.currentLocale = locale;
    this.currentFormatter = createLocaleFormatter(locale);
  }
}

async function createRuntime({
  locale = DEFAULT_UI_LOCALE,
  resources,
  supportedLocales = SUPPORTED_UI_LOCALES,
  fallbackLocale = DEFAULT_UI_LOCALE,
  onMissingKey,
}: CreateRuntimeOptions = {}): Promise<RuntimeImplementation> {
  const instance = i18next.createInstance();
  const loadLocale = resources ? undefined : loadBundledLocale;
  if (!resources) {
    const locales = [...new Set([locale, fallbackLocale])];
    resources = Object.fromEntries(
      await Promise.all(
        locales.map(async (value) => {
          if (!isSupportedUiLocale(value))
            throw new TypeError(`Unsupported UI locale: ${value}`);
          return [value, await loadBundledLocale(value)];
        }),
      ),
    );
  }
  const options: InitOptions = {
    lng: locale,
    fallbackLng: fallbackLocale,
    supportedLngs: [...supportedLocales],
    resources,
    ns: [...MESSAGE_NAMESPACES],
    defaultNS: DEFAULT_NAMESPACE,
    fallbackNS: DEFAULT_NAMESPACE,
    load: "currentOnly",
    nonExplicitSupportedLngs: false,
    returnNull: false,
    initAsync: false,
    interpolation: { escapeValue: false },
    saveMissing: Boolean(onMissingKey),
    missingKeyHandler: onMissingKey
      ? (languages, namespace, key) => {
          onMissingKey(languages[0] ?? fallbackLocale, namespace, key);
        }
      : undefined,
  };
  await instance.init(options);
  return new I18nRuntimeImplementation(instance, locale, loadLocale);
}

export async function createI18nRuntime({
  locale = DEFAULT_UI_LOCALE,
  onMissingKey,
}: {
  locale?: SupportedUiLocale;
  onMissingKey?: CreateRuntimeOptions["onMissingKey"];
} = {}): Promise<I18nRuntime> {
  return createRuntime({ locale, onMissingKey });
}

export function getI18nextInstance(runtime: I18nRuntime): i18n {
  return (runtime as RuntimeImplementation).instance;
}

export const createInternalI18nRuntime = createRuntime;
