import { useI18n } from "@lumoralingo/i18n/react";
import { isLiveAssistantProvider } from "@lumoralingo/shared";
import {
  assistantName,
  useLiveAssistantProviders,
} from "@lumoralingo/shared/assistant";
import { RetryIconButton } from "../../components/ui/RetryIconButton";
import { useGlobalState } from "../../context/GlobalContext";
import { getWebClientCache } from "../../lib/webClientCache";
import { Select, SettingsRow } from "./SettingsControls";

export function LiveAssistantProviderSetting() {
  const { t } = useI18n();
  const {
    state: { settings },
    actions: { updateSetting },
  } = useGlobalState();
  const savedProvider = settings.liveAssistantProvider;
  const {
    status,
    providers,
    selectedProvider,
    unavailableSelection,
    isSelectable,
    retry,
  } = useLiveAssistantProviders({
    cache: getWebClientCache(),
    enabled: true,
    savedProvider,
  });
  const title = t("settings:liveAssistant.providerTitle");

  return (
    <SettingsRow
      title={title}
      description={
        unavailableSelection && savedProvider
          ? t("settings:liveAssistant.providerUnavailable", {
              provider: assistantName(savedProvider),
            })
          : undefined
      }
    >
      <div
        role="group"
        aria-label={title}
        className="flex w-full items-center gap-2 text-sm text-text-muted md:w-[240px] md:justify-end"
      >
        {status === "error" ? (
          <>
            <span role="status">
              {t("settings:liveAssistant.providersLoadFailed")}
            </span>
            <RetryIconButton
              label={t("settings:liveAssistant.retryProviders")}
              onClick={retry}
            />
          </>
        ) : status !== "ready" ? (
          <span role="status">{t("common:status.loading")}</span>
        ) : !providers.length ? (
          <span role="status">{t("settings:liveAssistant.noProviders")}</span>
        ) : providers.length === 1 && selectedProvider ? (
          <span dir="ltr" className="text-text-primary">
            {assistantName(selectedProvider)}
          </span>
        ) : (
          <Select
            mode="dropdown"
            options={providers}
            value={selectedProvider ?? ""}
            getOptionLabel={(value) =>
              isLiveAssistantProvider(value)
                ? assistantName(value)
                : t("settings:liveAssistant.chooseProvider")
            }
            onChange={(value) => {
              if (isSelectable(value))
                updateSetting("liveAssistantProvider", value);
            }}
          />
        )}
      </div>
    </SettingsRow>
  );
}
