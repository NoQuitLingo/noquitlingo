import { useI18n } from "@lumoralingo/i18n/react";

interface VocabItem {
  word: string;
  definition?: string | null;
}

type RawVocabItem = string | VocabItem;

interface VocabGridProps {
  words?: RawVocabItem[];
  show_translation?: boolean;
  challenge_mode?: boolean;
  monolingual?: boolean;
}

const VocabGrid = ({
  words = [],
  show_translation = false,
  challenge_mode = false,
  monolingual = false,
}: VocabGridProps) => {
  const { t } = useI18n();
  if (!words || words.length === 0) return null;

  const getHoverText = (word: string) => {
    if (monolingual) return t("aui:components.vocab.define", { word });
    return t(
      show_translation
        ? "aui:components.vocab.translation"
        : "aui:components.vocab.tapVerify",
    );
  };

  return (
    <div className="w-full max-w-2xl bg-surface-card border border-border rounded-xl p-6">
      <div className="flex justify-between items-center mb-6">
        <h3 className="font-serif text-xl text-text-primary">
          {t("aui:components.vocab.review")}
        </h3>
        <div className="flex gap-2">
          {challenge_mode && (
            <span className="text-[10px] bg-status-error-fg/10 text-status-error-fg border border-status-error-fg/30 px-2 py-1 rounded font-mono uppercase tracking-widest animate-pulse">
              {t("aui:components.vocab.recallChallenge")}
            </span>
          )}
          {monolingual && (
            <span className="text-[10px] bg-status-info-fg/10 text-status-info-fg border border-status-info-fg/30 px-2 py-1 rounded font-mono uppercase tracking-widest">
              {t("aui:components.vocab.learningLanguageOnly")}
            </span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
        {words.map((item, idx) => {
          const word = typeof item === "object" ? item.word : item;
          const definition = typeof item === "object" ? item.definition : null;

          return (
            <div
              key={idx}
              className="group relative aspect-square bg-surface-raised border border-border rounded-lg hover:border-action-primary-bg transition-all cursor-pointer flex flex-col items-center justify-center p-4 text-center"
            >
              {/* Word */}
              <span className="font-serif text-lg text-text-primary group-hover:scale-110 transition-transform">
                {word}
              </span>

              {/* Translation / Definition Overlay */}
              <div className="absolute inset-0 bg-action-primary-bg/90 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center rounded-lg backdrop-blur-sm p-2">
                <span className="text-text-primary font-bold text-sm">
                  {definition || getHoverText(word)}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      <p className="mt-4 text-center text-xs text-text-muted font-mono">
        {t("aui:components.vocab.hint")}
      </p>
    </div>
  );
};

export default VocabGrid;
