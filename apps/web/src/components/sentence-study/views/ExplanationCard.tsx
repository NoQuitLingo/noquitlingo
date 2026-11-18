import type { ComponentType, ReactElement, ReactNode } from "react";
import type { MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import ReactMarkdown from "react-markdown";
import {
  Search,
  CheckCircle,
  HelpCircle,
  BookOpen,
  Brain,
  Zap,
  RefreshCw,
} from "lucide-react";

interface ExplanationCardProps {
  simplifiedText: string;
  simplifyStage: number;
  isSimplifying: boolean;
  errorMessage?: string;
  onSimplifiedResponse: (isUnderstood: boolean) => void;
  onRetry?: () => void;
}

interface StageConfig {
  color: string;
  borderColor: string;
  bgColor: string;
  icon: ComponentType<{ className?: string }>;
  labelId: MessageKey;
  gradient: string;
}

// Markdown components for styled rendering
const markdownComponents: Record<
  string,
  ({ children }: { children?: ReactNode }) => ReactElement
> = {
  p: ({ children }) => (
    <p className="mb-3 last:mb-0 leading-relaxed">{children}</p>
  ),
  ul: ({ children }) => (
    <ul className="list-none mb-3 space-y-2">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="mb-3 list-decimal space-y-2 ps-5">{children}</ol>
  ),
  li: ({ children }) => (
    <li className="flex gap-2">
      <span className="text-current opacity-70 mt-1.5 w-1.5 h-1.5 rounded-full bg-current flex-shrink-0" />
      <span>{children}</span>
    </li>
  ),
  strong: ({ children }) => (
    <strong className="font-bold opacity-100">{children}</strong>
  ),
  em: ({ children }) => (
    <em className="opacity-90 not-italic border-b border-current/30">
      {children}
    </em>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-3 rounded-e border-s-2 border-current/30 bg-surface-canvas/10 py-1 ps-4 italic opacity-90">
      {children}
    </blockquote>
  ),
  code: ({ children }) => (
    <code className="bg-surface-canvas/20 rounded px-1.5 py-0.5 font-mono text-sm opacity-90 mx-1">
      {children}
    </code>
  ),
};

const STAGE_CONFIG: Record<number, StageConfig> = {
  1: {
    color: "text-status-success-fg",
    borderColor: "border-status-success-fg",
    bgColor: "bg-status-success-fg",
    icon: Search,
    labelId: "learning:sentenceAssistance.studyStages.1",
    gradient: "from-status-success-fg/10 to-transparent",
  },
  2: {
    color: "text-category-sentenceStudy-fg",
    borderColor: "border-category-sentenceStudy-border",
    bgColor: "bg-category-sentenceStudy-bg",
    icon: Zap,
    labelId: "learning:sentenceAssistance.studyStages.2",
    gradient: "from-category-sentenceStudy-bg/10 to-transparent",
  },
  3: {
    color: "text-category-review-fg",
    borderColor: "border-category-review-border",
    bgColor: "bg-category-review-bg",
    icon: BookOpen,
    labelId: "learning:sentenceAssistance.studyStages.3",
    gradient: "from-category-review-bg/10 to-transparent",
  },
  4: {
    color: "text-category-podcast-fg",
    borderColor: "border-category-podcast-border",
    bgColor: "bg-category-podcast-bg",
    icon: Brain,
    labelId: "learning:sentenceAssistance.studyStages.4",
    gradient: "from-category-podcast-bg/10 to-transparent",
  },
};

const ExplanationCard = ({
  simplifiedText,
  simplifyStage,
  isSimplifying,
  errorMessage,
  onSimplifiedResponse,
  onRetry,
}: ExplanationCardProps) => {
  const { t } = useI18n();
  const config = STAGE_CONFIG[simplifyStage] || STAGE_CONFIG[1];
  const Icon = config.icon;
  const hasLoadError = Boolean(errorMessage);

  if (!simplifiedText && !isSimplifying && !hasLoadError) return null;

  return (
    <div
      className={`w-full mt-4 md:mt-8 relative overflow-hidden rounded-xl border border-border shadow-card backdrop-blur-md bg-surface-card/95 transition-all duration-300`}
    >
      {/* Dynamic Gradient Background */}
      <div
        className={`absolute inset-0 bg-gradient-to-b ${config.gradient} opacity-20 pointer-events-none`}
      />

      {/* Top Border Accent */}
      <div
        className={`absolute top-0 left-0 right-0 h-1 ${config.bgColor} shadow-[0_0_10px_currentColor] opacity-80`}
      />

      <div className="relative p-4 md:p-8">
        {/* Header */}
        <div className="flex items-center justify-between mb-4 md:mb-6">
          <div className="flex items-center gap-3">
            <div
              className={`p-2 rounded-lg bg-surface-raised border border-border ${config.color}`}
            >
              <Icon className="w-5 h-5" />
            </div>
            <div>
              <h3
                className={`font-bold uppercase tracking-wider text-sm ${config.color} drop-shadow-sm`}
              >
                {t(config.labelId)}
              </h3>
              <div className="text-xs text-text-muted flex items-center gap-1.5 mt-0.5">
                <span>
                  {t("learning:sentenceAssistance.stageProgress", {
                    stage: simplifyStage,
                    total: 4,
                  })}
                </span>
                <span className="w-1 h-1 rounded-full bg-text-muted" />
                <span>{t("learning:sentenceAssistance.analysis")}</span>
              </div>
            </div>
          </div>

          {isSimplifying && (
            <div className="flex items-center gap-1.5">
              <span className="relative flex h-2.5 w-2.5">
                <span
                  className={`animate-ping absolute inline-flex h-full w-full rounded-full ${config.bgColor} opacity-75`}
                ></span>
                <span
                  className={`relative inline-flex rounded-full h-2.5 w-2.5 ${config.bgColor}`}
                ></span>
              </span>
            </div>
          )}
        </div>

        {/* Content */}
        <div
          className={`font-serif text-base md:text-lg leading-relaxed ${config.color} selection:bg-surface-raised/20 selection:text-text-primary min-h-[60px] md:min-h-[100px]`}
        >
          {hasLoadError ? (
            <div
              role="alert"
              className="flex flex-col items-center justify-center py-6 gap-4 text-center"
            >
              <p className="text-sm text-status-error-fg">{errorMessage}</p>
              <button
                type="button"
                onClick={() => onRetry?.()}
                className="flex items-center gap-2 px-6 py-2.5 bg-status-error-fg/20 hover:bg-status-error-fg/30 text-status-error-fg border border-status-error-fg/30 rounded-lg transition-all active:scale-95 font-bold uppercase text-xs tracking-widest"
              >
                <RefreshCw className="w-4 h-4" />
                <span>{t("learning:study.retry")}</span>
              </button>
            </div>
          ) : null}
          {simplifiedText ? (
            <div className="animate-in fade-in duration-300">
              <ReactMarkdown components={markdownComponents}>
                {simplifiedText}
              </ReactMarkdown>
            </div>
          ) : (
            isSimplifying && (
              <div className="flex flex-col items-center justify-center py-8 gap-4 opacity-50">
                <div className="flex gap-2">
                  <div
                    className={`w-2 h-2 rounded-full ${config.bgColor} animate-bounce`}
                    style={{ animationDelay: "0ms" }}
                  />
                  <div
                    className={`w-2 h-2 rounded-full ${config.bgColor} animate-bounce`}
                    style={{ animationDelay: "150ms" }}
                  />
                  <div
                    className={`w-2 h-2 rounded-full ${config.bgColor} animate-bounce`}
                    style={{ animationDelay: "300ms" }}
                  />
                </div>
                <span className="font-mono text-xs uppercase tracking-widest">
                  {t("learning:sentenceAssistance.processing")}
                </span>
              </div>
            )
          )}
        </div>

        {/* Actions */}
        {!isSimplifying && simplifiedText && !hasLoadError && (
          <div className="mt-4 md:mt-8 grid grid-cols-2 gap-3 sm:gap-4 border-t border-border pt-4 md:pt-6 animate-in fade-in slide-in-from-bottom-1 duration-300">
            <button
              onClick={() => onSimplifiedResponse(true)}
              className="w-full min-w-0 flex items-center justify-center gap-1.5 sm:gap-2 px-3 sm:px-6 py-3.5 font-bold uppercase text-xs sm:text-sm tracking-wide transition-all rounded-lg border border-action-primary-bg bg-action-primary-bg text-action-primary-fg hover:bg-action-primary-bg/90 active:scale-95 shadow-sm"
            >
              <CheckCircle className="w-4 h-4" />
              <span className="truncate">
                {t(
                  simplifyStage === 4
                    ? "learning:study.understood"
                    : "learning:study.gotIt",
                )}
              </span>
            </button>

            <button
              onClick={() => onSimplifiedResponse(false)}
              className={`w-full min-w-0 flex items-center justify-center gap-1.5 sm:gap-2 px-3 sm:px-6 py-3.5 border transition-all rounded-lg font-bold uppercase text-xs sm:text-sm tracking-wide active:scale-95 ${
                simplifyStage < 4
                  ? "border-border-default bg-surface-raised text-text-secondary hover:bg-surface-cardHover hover:text-text-primary shadow-sm"
                  : "border-border text-text-muted bg-surface-card cursor-not-allowed opacity-50"
              }`}
              disabled={simplifyStage >= 4}
            >
              <HelpCircle className="w-4 h-4" />
              <span className="truncate">
                {t(
                  simplifyStage < 4
                    ? "learning:study.stillUnclear"
                    : "learning:study.maxLevel",
                )}
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default ExplanationCard;
