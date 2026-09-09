import { createI18nRuntime, isSupportedUiLocale } from "@lumoralingo/i18n";

import { initializeRecoveryController } from "./recoveryController";

async function initializeRecoveryPage(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const requestedLocale = params.get("locale");
  const locale = isSupportedUiLocale(requestedLocale)
    ? requestedLocale
    : "en-US";
  const runtime = await createI18nRuntime({ locale });

  initializeRecoveryController({
    runtime,
    documentRef: document,
    windowRef: window,
    title: params.get("title"),
    message: params.get("message"),
    canRestoreLocalData: params.get("localRecoveryAllowed") === "1",
  });
}

void initializeRecoveryPage();
