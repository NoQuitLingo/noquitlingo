import { useI18n } from "@lumoralingo/i18n/react";
import { useLiveAssistantModels } from "@lumoralingo/shared/assistant";
import { RetryIconButton } from "../../components/ui/RetryIconButton";
import { useGlobalState } from "../../context/GlobalContext";
import { Select, SettingsRow } from "./SettingsControls";

export function LiveAssistantModelSetting() {
  const { t } = useI18n();
  const {
    state: { settings },
    actions: { updateSetting },
  } = useGlobalState();
  const { status, models, selectedModel, isSelectable, retry } =
    useLiveAssistantModels(settings.liveAssistantModel);
  const title = t("settings:liveAssistant.modelTitle");

  return (
    <SettingsRow title={title}>
      <div
        role="group"
        aria-label={title}
        className="flex w-full items-center gap-2 text-sm text-text-muted md:w-[240px] md:justify-end"
      >
        {status === "error" ? (
          <>
            <span role="status">
              {t("settings:liveAssistant.modelsLoadFailed")}
            </span>
            <RetryIconButton
              label={t("settings:liveAssistant.retryModels")}
              onClick={retry}
            />
          </>
        ) : status !== "ready" ? (
          <span role="status">{t("common:status.loading")}</span>
        ) : !models.length ? (
          <span role="status">{t("settings:liveAssistant.noModels")}</span>
        ) : (
          <Select
            mode="dropdown"
            wrapLabels
            options={models.map((model) => model.id)}
            value={selectedModel?.id ?? ""}
            getOptionLabel={(value) =>
              models.find((model) => model.id === value)?.name ??
              t("settings:liveAssistant.chooseModel")
            }
            onChange={(value) => {
              if (isSelectable(value))
                updateSetting("liveAssistantModel", value);
            }}
          />
        )}
      </div>
    </SettingsRow>
  );
}
