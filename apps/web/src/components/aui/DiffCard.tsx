import { useI18n } from "@lumoralingo/i18n/react";

interface DiffCardProps {
  original: string;
  corrected: string;
  label?: string;
}

const DiffCard = ({ original, corrected, label }: DiffCardProps) => {
  const { t } = useI18n();
  // Simple diff logic visualization (for now just side by side/stacked)
  // Real implementation would use diff-match-patch

  return (
    <div className="w-full max-w-lg bg-surface-card border border-border rounded-lg overflow-hidden group hover:border-text-muted transition-colors">
      <div className="px-4 py-2 bg-surface-raised border-b border-border flex justify-between items-center">
        <span className="text-[10px] uppercase tracking-widest text-text-muted font-mono">
          {label ?? t("aui:components.diff.correction")}
        </span>
      </div>

      <div className="p-4 space-y-4">
        {/* Original (Incorrect) */}
        <div className="relative pl-3 border-l-2 border-status-error-fg/50">
          <p className="font-mono text-xs text-status-error-fg/70 mb-1 uppercase tracking-wider">
            {t("aui:components.diff.youSaid")}
          </p>
          <p className="text-text-primary opacity-60 line-through decoration-status-error-fg/50 decoration-2">
            {original}
          </p>
        </div>

        {/* Corrected */}
        <div className="relative pl-3 border-l-2 border-action-primary-bg">
          <p className="font-mono text-xs text-action-primary-bg mb-1 uppercase tracking-wider">
            {t("aui:components.diff.better")}
          </p>
          <p className="text-text-primary font-medium text-lg">{corrected}</p>
        </div>
      </div>
    </div>
  );
};

export default DiffCard;
