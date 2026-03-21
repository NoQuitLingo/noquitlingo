/**
 * OverviewView - Article Overview before studying
 * Shows summary, Chinese translation, key topics, and difficulty hint
 */
import { motion } from "framer-motion";
import { ChevronLeft, BookOpen, Loader2, GraduationCap } from "lucide-react";
import { usePodcast } from "../../../context/PodcastContext";

interface ArticleData {
  title?: string;
  sentence_count?: number;
  sentences?: unknown[];
}

interface ArticleOverview {
  summary_en?: string;
  summary_zh?: string;
  key_topics?: string[];
  difficulty_hint?: string;
}

interface OverviewViewProps {
  article: ArticleData | null;
  overview: ArticleOverview | null;
  overviewStreamContent?: string;
  onBack: () => void;
  onStartStudying: () => void;
}

const OverviewView = ({
  article,
  overview,
  overviewStreamContent = "",
  onBack,
  onStartStudying,
}: OverviewViewProps) => {
  const { currentEpisode } = usePodcast();
  const sentenceCount =
    article?.sentence_count || article?.sentences?.length || 0;

  // Helper to extract fields from partial JSON string
  const parsePartialJSON = (jsonStr: string): ArticleOverview | null => {
    if (!jsonStr) return null;
    const result: ArticleOverview = {};

    const extractField = (key: string): string | null => {
      // Match key and opening quote: "key": "
      const regex = new RegExp(`"${key}"\\s*:\\s*"`, "g");
      const match = regex.exec(jsonStr);
      if (!match) return null;

      const startIndex = match.index + match[0].length;
      let content = "";
      let isEscaped = false;

      for (let i = startIndex; i < jsonStr.length; i += 1) {
        const char = jsonStr[i];
        if (isEscaped) {
          content += char;
          isEscaped = false;
          continue;
        }
        if (char === "\\") {
          isEscaped = true;
          continue; // Skip the backslash itself
        }
        if (char === '"') {
          break; // Found closing quote
        }
        content += char;
      }
      return content;
    };

    result.summary_en = extractField("summary_en") || undefined;
    result.summary_zh = extractField("summary_zh") || undefined;

    // Simple array extraction for key_topics is harder, skipping for streaming
    // Only streaming text fields is critical

    return result;
  };

  const partialOverview = parsePartialJSON(overviewStreamContent);
  const displayOverview =
    overview || (partialOverview?.summary_en ? partialOverview : null);
  const keyTopics = displayOverview?.key_topics || [];
  const isStreaming = !overview && !!overviewStreamContent;

  return (
    <div className="relative flex h-safe-viewport flex-col overflow-hidden bg-bg-base font-sans text-text-primary">
      {/* Background Ambience */}
      <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
      <div className="fixed inset-0 opacity-30 pointer-events-none">
        <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-accent-primary/15 via-transparent to-transparent blur-3xl" />
        <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-accent-secondary/15 via-transparent to-transparent blur-3xl" />
      </div>
      <div
        className="fixed inset-0 opacity-[0.02] pointer-events-none"
        style={{
          backgroundImage: `linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)`,
          backgroundSize: "80px 80px",
        }}
      />

      {/* Header */}
      <header className="relative z-10 flex h-14 items-center justify-between border-b border-border-default bg-bg-base/90 px-4 backdrop-blur-xl md:h-16 md:px-8">
        <button
          onClick={onBack}
          className="flex items-center gap-2 text-text-secondary hover:text-text-primary transition-colors group px-3 py-1.5 rounded-lg hover:bg-bg-surface"
        >
          <ChevronLeft className="w-4 h-4 transition-transform group-hover:-translate-x-1" />
          <span className="text-xs font-bold uppercase tracking-wider">
            Back
          </span>
        </button>
        <div className="text-[10px] font-mono text-text-muted uppercase tracking-widest border border-border px-3 py-1 rounded-full bg-bg-surface">
          {sentenceCount} Sentences
        </div>
      </header>

      {/* Main Content */}
      <main
        className={`relative z-10 flex-1 min-h-0 overflow-y-auto overscroll-y-contain custom-scrollbar p-4 md:p-12 ${currentEpisode ? "pb-32" : ""}`}
      >
        <div className="max-w-3xl w-full mx-auto">
          {/* Article Title */}
          <div className="mb-8 md:mb-10 text-center">
            <h1 className="font-serif text-2xl md:text-5xl font-bold text-text-primary tracking-tight leading-tight mb-4 px-2">
              {article?.title}
            </h1>
            <div className="h-1 w-24 bg-accent-primary/30 mx-auto rounded-full" />
          </div>

          {!displayOverview ? (
            <div className="flex flex-col items-center justify-center py-24 bg-bg-surface border border-border rounded-2xl">
              <Loader2 className="w-10 h-10 animate-spin text-accent-primary mb-6" />
              <p className="text-text-muted font-mono text-xs uppercase tracking-widest animate-pulse">
                {overviewStreamContent
                  ? "Generating Overview..."
                  : "Analyzing Article Context..."}
              </p>
            </div>
          ) : (
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.7, ease: "easeOut" }}
              className="space-y-8"
            >
              {/* English Summary */}
              <div
                className={`p-8 border border-border bg-bg-surface backdrop-blur-md rounded-2xl shadow-soft transition-all duration-500 hover:border-border-hover ${isStreaming ? "border-t-accent-primary/50 shadow-[0_-5px_20px_-5px_rgba(var(--color-accent-primary-rgb),0.1)]" : ""}`}
              >
                <div className="flex items-center gap-3 mb-6 border-b border-border pb-4">
                  <div
                    className={`p-2 rounded-lg bg-accent-primary/10 ${isStreaming ? "animate-pulse" : ""}`}
                  >
                    <BookOpen className="w-5 h-5 text-accent-primary" />
                  </div>
                  <span className="text-sm font-bold text-accent-primary uppercase tracking-widest">
                    Executive Summary
                  </span>
                </div>
                <p className="font-serif text-lg md:text-xl leading-loose text-text-primary">
                  {displayOverview.summary_en ||
                    (isStreaming && (
                      <span className="animate-pulse opacity-50">
                        Analyzing content structure...
                      </span>
                    ))}
                  {isStreaming && !displayOverview.summary_zh && (
                    <span className="inline-block w-2 h-5 ml-1 bg-accent-primary animate-pulse align-middle" />
                  )}
                </p>
              </div>

              {/* Chinese Translation */}
              {(displayOverview.summary_zh || isStreaming) && (
                <div className="p-6 md:p-8 border border-border bg-bg-elevated rounded-2xl">
                  <div className="flex items-center gap-3 mb-4">
                    <span className="text-[10px] font-mono text-text-muted uppercase tracking-widest">
                      Chinese Translation
                    </span>
                  </div>
                  <p className="text-sm md:text-lg leading-loose text-text-secondary font-light text-justify">
                    {displayOverview.summary_zh}
                    {isStreaming && displayOverview.summary_zh && (
                      <span className="inline-block w-2 h-5 ml-1 bg-text-muted animate-pulse align-middle" />
                    )}
                  </p>
                </div>
              )}

              {/* Key Topics */}
              {keyTopics.length > 0 && (
                <div className="flex flex-wrap gap-3 justify-center py-4">
                  {keyTopics.map((topic, i) => (
                    <span
                      key={i}
                      className="px-4 py-2 text-xs font-mono font-bold uppercase tracking-wider bg-bg-surface border border-border text-text-secondary rounded-lg hover:text-text-primary hover:bg-bg-elevated hover:border-border-hover transition-all cursor-default"
                    >
                      #{topic}
                    </span>
                  ))}
                </div>
              )}

              {/* Difficulty Hint */}
              {displayOverview.difficulty_hint && (
                <div className="flex flex-col md:flex-row items-center justify-center gap-3 text-xs font-mono text-semantic-warning/80 bg-semantic-warning/5 py-3 px-6 rounded-2xl border border-semantic-warning/10 mx-auto w-full md:w-fit max-w-2xl text-center md:text-left">
                  <span className="text-xl shrink-0">💡</span>
                  <span className="leading-relaxed">
                    {displayOverview.difficulty_hint}
                  </span>
                </div>
              )}

              {/* Start Button */}
              {!isStreaming && (
                <div className="sticky bottom-0 z-20 flex w-full justify-center bg-gradient-to-t from-bg-base via-bg-base/90 to-transparent p-4 pb-12 pt-4 md:relative md:bg-none md:p-0 md:pb-12 md:pt-8">
                  <button
                    onClick={onStartStudying}
                    className="group relative flex items-center justify-center gap-3 w-full md:w-auto px-8 py-4 md:px-12 md:py-5 bg-accent-primary text-text-inverse font-bold uppercase text-sm tracking-widest rounded-xl hover:bg-accent-primary/90 transition-all shadow-[0_0_20px_rgba(var(--color-accent-primary-rgb),0.3)] hover:shadow-[0_0_40px_rgba(var(--color-accent-primary-rgb),0.5)] hover:-translate-y-1 active:scale-95 overflow-hidden"
                  >
                    <div className="absolute inset-0 bg-bg-surface/20 translate-y-full group-hover:translate-y-0 transition-transform duration-500" />
                    <GraduationCap className="w-5 h-5 relative z-10" />
                    <span className="relative z-10">Start Deep Study</span>
                  </button>
                </div>
              )}
            </motion.div>
          )}
        </div>
      </main>
    </div>
  );
};

export default OverviewView;
