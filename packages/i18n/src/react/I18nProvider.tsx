import {
  I18nextProvider,
  setI18n,
  useTranslation,
  type I18nextProviderProps,
} from "react-i18next";
import {
  useCallback,
  useMemo,
  type PropsWithChildren,
  type ReactElement,
} from "react";

import type { MessageKey } from "../generated/message-keys";
import { createLocaleFormatter } from "../formatting";
import type {
  MessageDescriptor,
  MessageValues,
} from "../core/messageDescriptor";
import { getI18nextInstance, type I18nRuntime } from "../core/runtime";
import {
  DEFAULT_UI_LOCALE,
  getTextDirection,
  isPseudoLocale,
  isSupportedUiLocale,
  type RuntimeLocale,
  type SupportedUiLocale,
} from "../core/locale";

export interface I18nProviderProps extends PropsWithChildren {
  runtime: I18nRuntime;
}

function resolvedRuntimeLocale(value: unknown): RuntimeLocale {
  if (isSupportedUiLocale(value) || isPseudoLocale(value)) return value;
  return DEFAULT_UI_LOCALE;
}

export function installDefaultReactI18nRuntime(runtime: I18nRuntime): void {
  setI18n(getI18nextInstance(runtime));
}

export function I18nProvider({
  runtime,
  children,
}: I18nProviderProps): ReactElement {
  const props: I18nextProviderProps = {
    i18n: getI18nextInstance(runtime),
    children,
  };
  return <I18nextProvider {...props} />;
}

export function useI18n() {
  const { i18n } = useTranslation();
  const locale = resolvedRuntimeLocale(i18n.resolvedLanguage ?? i18n.language);
  const formatter = useMemo(() => createLocaleFormatter(locale), [locale]);
  const t = useCallback(
    (id: MessageKey, values?: MessageValues) =>
      i18n.t(id, values as Record<string, unknown> | undefined),
    [i18n],
  );
  const formatMessage = useCallback(
    (descriptor: MessageDescriptor) => t(descriptor.id, descriptor.values),
    [t],
  );
  const changeLocale = useCallback(
    async (nextLocale: SupportedUiLocale) => {
      if (!isSupportedUiLocale(nextLocale)) {
        throw new TypeError(`Unsupported UI locale: ${String(nextLocale)}`);
      }
      await i18n.changeLanguage(nextLocale);
    },
    [i18n],
  );

  return {
    locale,
    direction: getTextDirection(locale),
    t,
    formatMessage,
    formatter,
    changeLocale,
  } as const;
}
