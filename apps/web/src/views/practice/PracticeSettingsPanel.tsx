import type { MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";

import type {
  PracticeDifficultyPreference,
  PracticeFeedbackMode,
  PracticeSettings,
  PracticeSettingsUpdate,
} from "./types";

interface PracticeSettingsPanelProps {
  settings: PracticeSettings;
  onChange: (changes: PracticeSettingsUpdate) => void;
}

const FEEDBACK_MODE_OPTIONS: Array<{
  value: PracticeFeedbackMode;
  labelKey: MessageKey;
}> = [
  {
    value: "explanation",
    labelKey: "learning:practice.settings.feedbackModes.explanation",
  },
  {
    value: "target",
    labelKey: "learning:practice.settings.feedbackModes.target",
  },
  {
    value: "bilingual",
    labelKey: "learning:practice.settings.feedbackModes.bilingual",
  },
];

const DIFFICULTY_OPTIONS: Array<{
  value: PracticeDifficultyPreference;
  labelKey: MessageKey;
}> = [
  { value: "auto", labelKey: "learning:practice.settings.difficulties.auto" },
  { value: "easy", labelKey: "learning:practice.settings.difficulties.easy" },
  { value: "core", labelKey: "learning:practice.settings.difficulties.core" },
  {
    value: "stretch",
    labelKey: "learning:practice.settings.difficulties.stretch",
  },
];

const optionClass = (active: boolean) =>
  `rounded-full border px-3 py-2 text-sm font-semibold transition-colors ${
    active
      ? "border-action-primary-bg/50 bg-surface-raised text-text-primary"
      : "border-border bg-surface-canvas/70 text-text-secondary hover:border-action-primary-bg/40 hover:text-text-primary"
  }`;

export default function PracticeSettingsPanel({
  settings,
  onChange,
}: PracticeSettingsPanelProps) {
  const { t } = useI18n();

  return (
    <section className="rounded-[1.75rem] border border-border bg-surface-card/90 p-5 shadow-sm">
      <p className="text-xs uppercase tracking-[0.24em] text-text-muted">
        {t("learning:practice.settings.eyebrow")}
      </p>
      <h2 className="mt-2 text-xl font-semibold text-text-primary">
        {t("learning:practice.settings.title")}
      </h2>
      <p className="mt-2 text-sm leading-6 text-text-secondary">
        {t("learning:practice.settings.description")}
      </p>

      <div className="mt-5 space-y-5">
        <div>
          <h3 className="text-sm font-semibold text-text-primary">
            {t("learning:practice.settings.feedbackMode")}
          </h3>
          <div className="mt-3 flex flex-wrap gap-2">
            {FEEDBACK_MODE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => onChange({ feedback_mode: option.value })}
                className={optionClass(settings.feedback_mode === option.value)}
              >
                {t(option.labelKey)}
              </button>
            ))}
          </div>
        </div>

        <div>
          <h3 className="text-sm font-semibold text-text-primary">
            {t("learning:practice.settings.difficulty")}
          </h3>
          <div className="mt-3 flex flex-wrap gap-2">
            {DIFFICULTY_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() =>
                  onChange({ difficulty_preference: option.value })
                }
                className={optionClass(
                  settings.difficulty_preference === option.value,
                )}
              >
                {t(option.labelKey)}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <button
            type="button"
            aria-pressed={settings.reflection_prompt_enabled}
            onClick={() =>
              onChange({
                reflection_prompt_enabled: !settings.reflection_prompt_enabled,
              })
            }
            className="rounded-2xl border border-border bg-surface-canvas/70 p-4 text-start transition-colors hover:border-action-primary-bg/40"
          >
            <span className="text-sm font-semibold text-text-primary">
              {t("learning:practice.settings.reflectionPrompt")}
            </span>
            <span className="mt-1 block text-sm text-text-secondary">
              {t(
                settings.reflection_prompt_enabled
                  ? "learning:practice.settings.enabled"
                  : "learning:practice.settings.disabled",
              )}
            </span>
          </button>
          <button
            type="button"
            aria-pressed={settings.skeleton_hints_enabled}
            onClick={() =>
              onChange({
                skeleton_hints_enabled: !settings.skeleton_hints_enabled,
              })
            }
            className="rounded-2xl border border-border bg-surface-canvas/70 p-4 text-start transition-colors hover:border-action-primary-bg/40"
          >
            <span className="text-sm font-semibold text-text-primary">
              {t("learning:practice.settings.skeletonHints")}
            </span>
            <span className="mt-1 block text-sm text-text-secondary">
              {t(
                settings.skeleton_hints_enabled
                  ? "learning:practice.settings.enabled"
                  : "learning:practice.settings.disabled",
              )}
            </span>
          </button>
        </div>
      </div>
    </section>
  );
}
