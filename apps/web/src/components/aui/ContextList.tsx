import { useMemo } from "react";
import { BookOpen, CheckCircle2 } from "lucide-react";
import { useI18n } from "@noquitlingo/i18n/react";
import ContextCard from "./ContextCard";
import SenseCard from "./SenseCard";

type ContextStatus = "unseen" | "learning" | "mastered";

interface ContextItem {
  id: number | string;
  word: string;
  text_content: string;
  translation?: string;
  source?: string;
  status?: ContextStatus;
  grammar_pattern?: string;
  part_of_speech?: string;
  sense_index?: number | null;
  definition?: string;
  definition_cn?: string;
  synonyms?: string[];
}

interface ProgressInfo {
  total: number;
  mastered: number;
  learning: number;
  unseen: number;
}

interface ContextListProps {
  word: string;
  contexts?: ContextItem[];
  progress?: ProgressInfo;
  show_progress?: boolean;
  compact?: boolean;
  onStatusChange?: (contextId: number | string, status: ContextStatus) => void;
  onAction?: (action: string, payload: Record<string, unknown>) => void;
}

interface SenseGroup {
  senseIndex: number;
  definition?: string;
  definitionCn?: string;
  partOfSpeech?: string;
  synonyms?: string[];
  items: ContextItem[];
}

/**
 * ProgressBar - Visual progress indicator
 */
const ProgressBar = ({
  total,
  mastered,
  learning,
}: Pick<ProgressInfo, "total" | "mastered" | "learning">) => {
  const masteredPercent = total > 0 ? (mastered / total) * 100 : 0;
  const learningPercent = total > 0 ? (learning / total) * 100 : 0;

  return (
    <div className="w-full h-2 bg-surface-raised rounded-full overflow-hidden">
      <div className="h-full flex">
        <div
          className="bg-status-success-fg transition-all duration-300"
          style={{ width: `${masteredPercent}%` }}
        />
        <div
          className="bg-status-warning-fg transition-all duration-300"
          style={{ width: `${learningPercent}%` }}
        />
      </div>
    </div>
  );
};

const ContextList = ({
  word,
  contexts = [],
  progress = { total: 0, mastered: 0, learning: 0, unseen: 0 },
  show_progress = true,
  compact = false,
  onStatusChange,
  onAction,
}: ContextListProps) => {
  const { formatter, t } = useI18n();
  // Group contexts by sense_index - MUST be before any early returns (React Hook rules)
  const groupedContexts = useMemo(() => {
    if (!contexts || contexts.length === 0) {
      return { sortedGroups: [], noSense: [] };
    }
    const groups: Record<number, SenseGroup> = {};
    const noSense: ContextItem[] = [];

    contexts.forEach((ctx) => {
      if (ctx.sense_index !== undefined && ctx.sense_index !== null) {
        const key = ctx.sense_index;
        if (!groups[key]) {
          groups[key] = {
            senseIndex: ctx.sense_index,
            definition: ctx.definition,
            definitionCn: ctx.definition_cn,
            partOfSpeech:
              ctx.part_of_speech ?? ctx.source?.replace("Collins - ", ""),
            synonyms: ctx.synonyms,
            items: [],
          };
        }
        groups[key].items.push(ctx);
      } else {
        noSense.push(ctx);
      }
    });

    const sortedGroups = Object.values(groups).sort(
      (a, b) => a.senseIndex - b.senseIndex,
    );
    return { sortedGroups, noSense };
  }, [contexts]);

  // Handle status change from child card
  const handleStatusChange = (
    contextId: number | string,
    newStatus: ContextStatus,
  ) => {
    onStatusChange?.(contextId, newStatus);
    onAction?.("context_status_changed", {
      context_id: contextId,
      status: newStatus,
      word,
    });
  };

  // Handle action from child card
  const handleAction = (action: string, payload: Record<string, unknown>) => {
    onAction?.(action, { ...payload, word });
  };

  if (!word) {
    return (
      <div className="text-center py-8 text-text-muted">
        <BookOpen className="w-12 h-12 mx-auto mb-3 opacity-50" />
        <p>{t("aui:components.context.selectWord")}</p>
      </div>
    );
  }

  if (contexts.length === 0) {
    return (
      <div className="text-center py-8 text-text-muted border border-dashed border-border/60 rounded-lg">
        <BookOpen className="w-10 h-10 mx-auto mb-2 opacity-50" />
        <p>{t("aui:components.context.noneForWord", { word })}</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h3 className="text-lg font-semibold text-text-primary">
            {t("aui:components.context.forWord", { word })}
          </h3>
          <span className="text-sm text-text-muted">
            {t("aui:components.context.total", {
              count: progress.total,
              formattedCount: formatter.formatNumber(progress.total),
            })}
          </span>
        </div>
      </div>

      {/* Progress bar */}
      {show_progress && progress.total > 0 && (
        <div className="space-y-2">
          <ProgressBar
            total={progress.total}
            mastered={progress.mastered}
            learning={progress.learning}
          />
          <div className="flex items-center gap-4 text-xs text-text-muted">
            <span className="flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3 text-status-success-fg" />
              {t("aui:components.context.masteredCount", {
                count: progress.mastered,
                formattedCount: formatter.formatNumber(progress.mastered),
              })}
            </span>
            <span className="flex items-center gap-1">
              <div className="w-2 h-2 rounded-full bg-status-warning-fg" />
              {t("aui:components.context.learningCount", {
                count: progress.learning,
                formattedCount: formatter.formatNumber(progress.learning),
              })}
            </span>
            <span className="flex items-center gap-1">
              <div className="w-2 h-2 rounded-full bg-text-muted" />
              {t("aui:components.context.unseenCount", {
                count: progress.unseen,
                formattedCount: formatter.formatNumber(progress.unseen),
              })}
            </span>
          </div>
        </div>
      )}

      {/* Grouped Contexts */}
      <div className="space-y-4">
        {groupedContexts.sortedGroups.map((group) => (
          <SenseCard
            key={group.senseIndex}
            senseIndex={group.senseIndex}
            definition={group.definition}
            definitionCn={group.definitionCn}
            partOfSpeech={group.partOfSpeech ?? null}
            synonyms={group.synonyms as never[] | undefined}
          >
            {group.items.map((context) => (
              <ContextCard
                key={context.id}
                {...context}
                compact={compact}
                onStatusChange={handleStatusChange}
                onAction={handleAction}
              />
            ))}
          </SenseCard>
        ))}

        {/* Render ungrouped contexts if any */}
        {groupedContexts.noSense.length > 0 && (
          <div className="space-y-3">
            {groupedContexts.noSense.map((context) => (
              <ContextCard
                key={context.id}
                {...context}
                compact={compact}
                onStatusChange={handleStatusChange}
                onAction={handleAction}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default ContextList;
