import { BookOpen, Languages } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";

type ScaffoldPanelProps = {
  definition: string;
  showDefinition: boolean;
  showTranslation: boolean;
  translation: string;
  onToggleDefinition: () => void;
  onToggleTranslation: () => void;
};

export function ScaffoldPanel({
  definition,
  showDefinition,
  showTranslation,
  translation,
  onToggleDefinition,
  onToggleTranslation,
}: ScaffoldPanelProps) {
  const { t } = useI18n();
  return (
    <div className="mt-4 space-y-3">
      <div className="flex gap-2">
        <button
          onClick={onToggleDefinition}
          className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-xs font-mono transition-all ${
            showDefinition
              ? "bg-action-info-bg/15 border border-action-info-bg/50 text-action-info-bg"
              : "bg-surface-card/50 border border-border text-text-muted hover:text-text-secondary"
          }`}
        >
          <BookOpen size={14} />
          {t("voice:legacyPractice.scaffold.definition")}
        </button>
        <button
          onClick={onToggleTranslation}
          className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-xs font-mono transition-all ${
            showTranslation
              ? "bg-status-error-fg/15 border border-status-error-fg/50 text-status-error-fg"
              : "bg-surface-card/50 border border-border text-text-muted hover:text-text-secondary"
          }`}
        >
          <Languages size={14} />
          {t("voice:legacyPractice.scaffold.translation")}
        </button>
      </div>

      {showDefinition && definition ? (
        <div className="p-3 rounded-lg bg-action-info-bg/5 border border-action-info-bg/20 text-sm text-text-secondary">
          <span className="text-action-info-bg text-xs font-mono">📖 </span>
          {definition}
        </div>
      ) : null}
      {showTranslation && translation ? (
        <div className="p-3 rounded-lg bg-status-error-fg/5 border border-status-error-fg/20 text-sm text-text-secondary">
          <span className="text-status-error-fg text-xs font-mono">🀄 </span>
          {translation}
        </div>
      ) : null}
    </div>
  );
}
