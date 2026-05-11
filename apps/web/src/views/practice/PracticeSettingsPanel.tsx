import type {
  PracticeDifficultyPreference,
  PracticeFeedbackLanguage,
  PracticeSettings,
  PracticeSettingsUpdate,
} from "./types";

interface PracticeSettingsPanelProps {
  settings: PracticeSettings;
  onChange: (changes: PracticeSettingsUpdate) => void;
}

const LANGUAGE_OPTIONS: Array<{
  value: PracticeFeedbackLanguage;
  label: string;
}> = [
  { value: "zh", label: "Chinese support" },
  { value: "en", label: "English immersion" },
  { value: "mixed", label: "Mixed" },
];

const DIFFICULTY_OPTIONS: Array<{
  value: PracticeDifficultyPreference;
  label: string;
}> = [
  { value: "auto", label: "Auto" },
  { value: "easy", label: "Easy" },
  { value: "core", label: "Core" },
  { value: "stretch", label: "Stretch" },
];

const optionClass = (active: boolean) =>
  `rounded-full border px-3 py-2 text-sm font-semibold transition-colors ${
    active
      ? "border-accent-primary/50 bg-bg-elevated text-text-primary"
      : "border-border bg-bg-base/70 text-text-secondary hover:border-accent-primary/40 hover:text-text-primary"
  }`;

export default function PracticeSettingsPanel({
  settings,
  onChange,
}: PracticeSettingsPanelProps) {
  return (
    <section className="rounded-[1.75rem] border border-border bg-bg-surface/90 p-5 shadow-sm">
      <p className="text-xs uppercase tracking-[0.24em] text-text-muted">
        Practice Defaults
      </p>
      <h2 className="mt-2 text-xl font-semibold text-text-primary">
        Keep practice low-pressure
      </h2>
      <p className="mt-2 text-sm leading-6 text-text-secondary">
        These defaults shape AI feedback and startup prompts without changing the
        rest of your learning settings.
      </p>

      <div className="mt-5 space-y-5">
        <div>
          <h3 className="text-sm font-semibold text-text-primary">
            Feedback language
          </h3>
          <div className="mt-3 flex flex-wrap gap-2">
            {LANGUAGE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => onChange({ feedback_language: option.value })}
                className={optionClass(
                  settings.feedback_language === option.value,
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <h3 className="text-sm font-semibold text-text-primary">Difficulty</h3>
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
                {option.label}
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
            className="rounded-2xl border border-border bg-bg-base/70 p-4 text-left transition-colors hover:border-accent-primary/40"
          >
            <span className="text-sm font-semibold text-text-primary">
              Reflection prompt
            </span>
            <span className="mt-1 block text-sm text-text-secondary">
              {settings.reflection_prompt_enabled ? "Enabled" : "Disabled"}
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
            className="rounded-2xl border border-border bg-bg-base/70 p-4 text-left transition-colors hover:border-accent-primary/40"
          >
            <span className="text-sm font-semibold text-text-primary">
              Skeleton hints
            </span>
            <span className="mt-1 block text-sm text-text-secondary">
              {settings.skeleton_hints_enabled ? "Enabled" : "Disabled"}
            </span>
          </button>
        </div>
      </div>
    </section>
  );
}
