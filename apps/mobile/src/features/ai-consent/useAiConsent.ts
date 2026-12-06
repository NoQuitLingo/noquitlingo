import { useEffect, useRef, useState } from "react";
import { aiConsentApi, ApiError, authService } from "@lumoralingo/api";
import { message } from "@lumoralingo/i18n";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { refreshMobileQueryConnectivity } from "../../lib/queryLifecycle";
import type { ConsentOption } from "./AiConsentOptions";
import { useAiPermissions } from "./useAiPermissions";
import {
  clearAiConsentIntent,
  rememberAiConsentDisplay,
  serializeAiConsentWrite,
  stageAiConsentIntent,
  useAiConsentIntents,
  useSeenAiDisclosure,
} from "./offlineAiConsent";

export function useAiConsent(
  active = true,
  mode: "settings" | "onboarding" = "settings",
) {
  const { scope, client, query, queryKey, isCurrent } =
    useAiPermissions(active);
  const [pending, setPending] = useState(false);
  const [madeChoice, setMadeChoice] = useState(false);
  const saving = useRef(false);
  const filter = { queryKey, exact: true } as const;
  const live = query.isSuccess ? query.data : null;
  const onboarding = active && mode === "onboarding";
  const seen = useSeenAiDisclosure(onboarding ? scope : null);
  const intents = useAiConsentIntents(active ? scope : null);
  const basis = live?.choices ?? (onboarding && seen.length > 0 ? seen : null);
  const data =
    basis && (onboarding || intents.length > 0)
      ? {
          choices: basis.map((choice) => {
            const intent = intents.find(
              (item) =>
                item.feature === choice.feature &&
                (!item.enabled ||
                  item.disclosure_version === choice.disclosure_version),
            );
            return intent ? { ...choice, enabled: intent.enabled } : choice;
          }),
        }
      : live;

  useEffect(() => {
    if (
      onboarding &&
      scope &&
      live &&
      isCurrent() &&
      client.getQueryData(queryKey) === live
    )
      rememberAiConsentDisplay(scope, live);
  }, [onboarding, scope, live, isCurrent, client, queryKey]);

  function reload() {
    refreshMobileQueryConnectivity();
    void client.resetQueries(filter);
  }

  async function save(option: ConsentOption, enabled: boolean) {
    const choice = data?.choices.find((row) => row.feature === option.id);
    if (
      !active ||
      !scope ||
      !isCurrent() ||
      saving.current ||
      !choice ||
      choice.disclosure_version !== option.version ||
      choice.enabled === enabled
    )
      return;

    if (onboarding) {
      stageAiConsentIntent(scope, choice, enabled);
      setMadeChoice(true);
      return;
    }
    const runtimeCurrent = authService.captureRuntimeGuard();
    saving.current = true;
    setPending(true);
    try {
      await serializeAiConsentWrite(scope, async () => {
        if (!runtimeCurrent() || !isCurrent()) return;
        // A later explicit Settings choice supersedes an earlier setup tap.
        clearAiConsentIntent(scope, option.id);
        const saved = await aiConsentApi.update(scope, {
          feature: option.id,
          enabled,
          disclosure_version: option.version,
        });
        if (!runtimeCurrent() || !isCurrent()) return;
        // A read started before PATCH could otherwise overwrite the saved choice.
        await client.cancelQueries(filter);
        if (!runtimeCurrent() || !isCurrent()) return;
        client.setQueryData(queryKey, saved);
        rememberAiConsentDisplay(scope, saved);
        setMadeChoice(true);
      });
    } catch (error) {
      if (!runtimeCurrent() || !isCurrent()) return;
      showNativeNotice({
        message: message(
          error instanceof ApiError &&
            error.code === "ai.consent.disclosure.changed"
            ? "settings:aiConsent.disclosureChanged"
            : "settings:aiConsent.saveFailed",
        ),
        tone: "warning",
        dedupeKey: "ai-consent-save",
      });
      // A timeout may follow a commit; withdraw the old snapshot and re-read.
      reload();
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  return {
    data,
    failed: query.isError,
    pending,
    madeChoice: madeChoice || (onboarding && intents.length > 0),
    reload,
    save,
  };
}
