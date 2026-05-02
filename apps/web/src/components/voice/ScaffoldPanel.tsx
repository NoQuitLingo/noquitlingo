import { BookOpen, Languages } from "lucide-react";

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
  return (
    <div className="mt-4 space-y-3">
      <div className="flex gap-2">
        <button
          onClick={onToggleDefinition}
          className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-xs font-mono transition-all ${
            showDefinition
              ? "bg-neon-cyan/15 border border-neon-cyan/50 text-neon-cyan"
              : "bg-bg-surface/50 border border-border text-text-muted hover:text-text-secondary"
          }`}
        >
          <BookOpen size={14} />
          Definition
        </button>
        <button
          onClick={onToggleTranslation}
          className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-xs font-mono transition-all ${
            showTranslation
              ? "bg-neon-pink/15 border border-neon-pink/50 text-neon-pink"
              : "bg-bg-surface/50 border border-border text-text-muted hover:text-text-secondary"
          }`}
        >
          <Languages size={14} />
          翻译
        </button>
      </div>

      {showDefinition && definition ? (
        <div className="p-3 rounded-lg bg-neon-cyan/5 border border-neon-cyan/20 text-sm text-text-secondary">
          <span className="text-neon-cyan text-xs font-mono">📖 </span>
          {definition}
        </div>
      ) : null}
      {showTranslation && translation ? (
        <div className="p-3 rounded-lg bg-neon-pink/5 border border-neon-pink/20 text-sm text-text-secondary">
          <span className="text-neon-pink text-xs font-mono">🀄 </span>
          {translation}
        </div>
      ) : null}
    </div>
  );
}
