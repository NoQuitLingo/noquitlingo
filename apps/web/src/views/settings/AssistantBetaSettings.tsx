import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { ChevronDown, FlaskConical } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  allTools,
  clientTools,
  canUseLiveAssistant,
  serverTools,
  type Name,
} from "@lumoralingo/shared/assistant";
import { useClientCapabilities } from "@lumoralingo/shared/client-policy";
import { featureReleaseStatus } from "@lumoralingo/shared/feature-release";
import { useToast } from "../../components/ui/Toast";
import { useGlobalState } from "../../context/GlobalContext";
import {
  saveAssistantSettings,
  useAssistantSettings,
  type AssistantSettingsUpdate,
} from "../../features/assistant/assistantSettings";
import { LiveAssistantModelSetting } from "./LiveAssistantModelSetting";
import { SettingsRow, Toggle } from "./SettingsControls";

const disclosure =
  "flex min-h-11 w-full items-center gap-2 rounded-lg text-start font-medium text-text-primary focus-visible:ring-2 focus-visible:ring-focus-ring";

function ToolPermissions({
  selected,
  onChange,
}: {
  selected: readonly Name[];
  onChange(update: AssistantSettingsUpdate): void;
}) {
  const { t, formatter } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3 border-t border-border-subtle pt-1">
      <button
        type="button"
        className={disclosure}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="flex-1">{t("settings:liveAssistant.toolTitle")}</span>
        <span className="text-sm font-normal text-text-secondary">
          {t("settings:liveAssistant.toolCount", {
            selected: formatter.formatNumber(selected.length),
            total: formatter.formatNumber(allTools.length),
          })}
        </span>
        <ChevronDown
          aria-hidden
          size={17}
          className={open ? "rotate-180" : ""}
        />
      </button>
      {open && (
        <div className="space-y-3 pb-3">
          <p className="text-sm leading-relaxed text-text-secondary">
            {t("settings:liveAssistant.toolsHint")}
          </p>
          <div className="flex flex-wrap gap-2">
            {[allTools, []].map((tools) => (
              <button
                key={tools.length}
                className="rounded-full bg-action-secondary-bg px-3 py-2 text-sm font-medium text-action-secondary-fg hover:bg-action-secondary-bgHover"
                type="button"
                onClick={() => onChange({ tools })}
              >
                {t(
                  tools.length
                    ? "settings:liveAssistant.selectAllTools"
                    : "settings:liveAssistant.selectNoTools",
                )}
              </button>
            ))}
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {[
              {
                title: t("settings:liveAssistant.appTools"),
                tools: clientTools,
              },
              {
                title: t("settings:liveAssistant.studyTools"),
                tools: serverTools,
              },
            ].map(({ title, tools }) => (
              <fieldset key={title} className="min-w-0">
                <legend className="mb-1 text-sm font-semibold text-text-primary">
                  {title}
                </legend>
                {tools.map((name) => (
                  <label
                    key={name}
                    className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-sm text-text-secondary hover:bg-surface-cardHover"
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 shrink-0 accent-action-primary-bg"
                      checked={selected.includes(name)}
                      onChange={(event) =>
                        onChange({ tool: name, checked: event.target.checked })
                      }
                    />
                    {t(`settings:liveAssistant.tools.${name}`)}
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function AssistantBetaSettings({ scope }: { scope: string }) {
  const { t } = useI18n();
  const { addToast } = useToast();
  const {
    state: { settings },
    actions: { updateSetting },
  } = useGlobalState();
  const { enabled, tools, textChat } = useAssistantSettings(scope);
  const assistant = canUseLiveAssistant(useClientCapabilities());
  const { hash, key } = useLocation();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (hash !== "#live-assistant") return;
    setOpen(true);
    button.current?.focus({ preventScroll: true });
    button.current?.scrollIntoView({ block: "start" });
  }, [hash, key]);
  function save(update: AssistantSettingsUpdate) {
    if (!saveAssistantSettings(scope, update))
      addToast(t("settings:aiConsent.saveFailed"), "warning");
  }
  const comics = t("navigation:dashboard.collections.visualReading.title");
  const title = t("settings:liveAssistant.title");
  const shortcut = t("settings:liveAssistant.showBrowseShortcut");
  const chat = t("settings:liveAssistant.textChat");
  return (
    <div className="mt-4 rounded-2xl border border-border-default px-4 py-1">
      <button
        ref={button}
        className={`${disclosure} scroll-mt-6`}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <FlaskConical size={18} aria-hidden />
        <span className="flex-1">{t("settings:betaFeatures.title")}</span>
        <ChevronDown
          aria-hidden
          size={18}
          className={open ? "rotate-180" : ""}
        />
      </button>
      {open && (
        <div className="divide-y divide-border-subtle border-t border-border-subtle pb-3">
          {featureReleaseStatus.comics === "beta" && (
            <div className="py-3">
              <SettingsRow title={comics} layout="inline">
                <Toggle
                  ariaLabel={comics}
                  value={settings.betaFeaturesEnabled}
                  onChange={(value) =>
                    updateSetting("betaFeaturesEnabled", value)
                  }
                />
              </SettingsRow>
            </div>
          )}
          {assistant && (
            <div className="pt-3">
              <SettingsRow title={title} layout="inline">
                <Toggle
                  ariaLabel={title}
                  value={enabled}
                  onChange={(value) => save({ enabled: value })}
                />
              </SettingsRow>
              <LiveAssistantModelSetting />
              {enabled && (
                <div className="mt-4 border-s-2 border-border-default ps-4">
                  <SettingsRow title={shortcut} layout="inline">
                    <Toggle
                      ariaLabel={shortcut}
                      value={settings.showLiveAssistantShortcut}
                      onChange={(value) =>
                        updateSetting("showLiveAssistantShortcut", value)
                      }
                    />
                  </SettingsRow>
                  <ToolPermissions selected={tools} onChange={save} />
                  <SettingsRow title={chat} layout="inline">
                    <Toggle
                      ariaLabel={chat}
                      value={textChat}
                      onChange={(value) => save({ textChat: value })}
                    />
                  </SettingsRow>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
