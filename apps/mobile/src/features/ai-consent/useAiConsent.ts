import { useRef, useState } from "react";
import { aiConsentApi, ApiError, authService } from "@lumoralingo/api";
import { message } from "@lumoralingo/i18n";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { refreshMobileQueryConnectivity } from "../../lib/queryLifecycle";
import type { ConsentOption } from "./AiConsentOptions";
import { useAiPermissions } from "./useAiPermissions";

export function useAiConsent(active = true) {
  const { scope, client, query, queryKey, isCurrent } =
    useAiPermissions(active);
  const [pending, setPending] = useState(false);
  const [madeChoice, setMadeChoice] = useState(false);
  const saving = useRef(false);
  const filter = { queryKey, exact: true } as const;
  const data = query.isSuccess ? query.data : null;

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

    const runtimeCurrent = authService.captureRuntimeGuard();
    saving.current = true;
    setPending(true);
    try {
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
      setMadeChoice(true);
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

  return { data, failed: query.isError, pending, madeChoice, reload, save };
}
