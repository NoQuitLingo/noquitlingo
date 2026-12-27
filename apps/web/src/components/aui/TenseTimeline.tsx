import { useState } from "react";
import { useI18n } from "@noquitlingo/i18n/react";

type Complexity = "medium" | "high";

interface TimelineEventBase {
  label: string;
  time: number;
  color: string;
  tooltip?: string;
}

interface PointEvent extends TimelineEventBase {
  type: "point";
}

interface RangeEvent extends TimelineEventBase {
  type: "range";
  start: number;
  end: number;
}

interface MarkerEvent extends TimelineEventBase {
  type: "marker";
}

type TimelineEvent = PointEvent | RangeEvent | MarkerEvent;

interface TimelineConfig {
  events: TimelineEvent[];
  formula: string;
  description: string;
}

interface TenseTimelineProps {
  tense: string;
  complexity?: Complexity;
}

const TenseTimeline = ({ tense, complexity = "high" }: TenseTimelineProps) => {
  const { t } = useI18n();
  const [hoveredEvent, setHoveredEvent] = useState<number | null>(null);

  // Timeline configuration based on tense
  const getTimelineConfig = (tenseName: string): TimelineConfig => {
    const configs: Record<string, TimelineConfig> = {
      "Present Perfect": {
        events: [
          {
            label: t("aui:components.timeline.pastAction"),
            time: -3,
            color: "rgb(var(--color-status-error-fg-rgb) / 1)",
            type: "point",
            tooltip: t("aui:components.timeline.pastActionTooltip"),
          },
          {
            label: t("aui:components.timeline.effectContinues"),
            time: 0,
            color: "rgb(var(--color-action-primary-bg-rgb) / 1)",
            type: "range",
            start: -3,
            end: 1,
            tooltip: t("aui:components.timeline.effectTooltip"),
          },
        ],
        formula: "have/has + V3",
        description: t("aui:components.timeline.presentPerfectDescription"),
      },
      "Past Perfect": {
        events: [
          {
            label: t("aui:components.timeline.earlierPast"),
            time: -4,
            color: "rgb(var(--color-status-error-fg-rgb) / 1)",
            type: "point",
            tooltip: t("aui:components.timeline.earlierPastTooltip"),
          },
          {
            label: t("aui:components.timeline.laterPast"),
            time: -1,
            color: "rgb(var(--color-status-info-fg-rgb) / 1)",
            type: "point",
            tooltip: t("aui:components.timeline.laterPastTooltip"),
          },
        ],
        formula: "had + V3",
        description: t("aui:components.timeline.pastPerfectDescription"),
      },
      "Future Perfect": {
        events: [
          {
            label: t("aui:components.timeline.futurePoint"),
            time: 3,
            color: "rgb(var(--color-status-info-fg-rgb) / 1)",
            type: "point",
            tooltip: t("aui:components.timeline.futurePointTooltip"),
          },
          {
            label: t("aui:components.timeline.completion"),
            time: 2,
            color: "rgb(var(--color-action-primary-bg-rgb) / 1)",
            type: "point",
            tooltip: t("aui:components.timeline.completionTooltip"),
          },
        ],
        formula: "will have + V3",
        description: t("aui:components.timeline.futurePerfectDescription"),
      },
    };

    return (
      configs[tenseName] || {
        events: [
          {
            label: t("aui:components.timeline.now"),
            time: 0,
            color: "var(--color-text-muted)",
            type: "marker" as const,
          },
        ],
        formula: t("aui:components.timeline.notApplicable"),
        description: t("aui:components.timeline.fallbackDescription"),
      }
    );
  };

  const config = getTimelineConfig(tense);

  // SVG dimensions
  const width = 600;
  const height = 200;
  const centerY = height / 2;
  const padding = 80;
  const timelineWidth = width - 2 * padding;

  // Map time to X coordinate (-5 to +5 range)
  const timeToX = (time: number) => padding + (time + 5) * (timelineWidth / 10);

  // Filter events for L2 (simplified - only show key points, no ranges)
  const eventsToShow =
    complexity === "medium"
      ? config.events.filter((e): e is PointEvent => e.type === "point")
      : config.events;

  return (
    <div className="w-full max-w-3xl bg-surface-card border border-border rounded-xl p-6">
      {/* Header */}
      <div className="mb-6">
        <h3 className="font-serif text-2xl text-text-primary mb-2">{tense}</h3>
        <p className="text-sm text-text-secondary mb-1">{config.description}</p>
        <code className="text-xs bg-surface-raised border border-border px-2 py-1 rounded text-action-primary-bg font-mono">
          {config.formula}
        </code>
      </div>

      {/* SVG Timeline */}
      <svg width={width} height={height} className="w-full">
        {/* Timeline Base Line */}
        <line
          x1={padding}
          y1={centerY}
          x2={width - padding}
          y2={centerY}
          stroke="var(--color-border-default)"
          strokeWidth="2"
        />

        {/* Arrow */}
        <polygon
          points={`${width - padding},${centerY} ${width - padding - 10},${centerY - 5} ${width - padding - 10},${centerY + 5}`}
          fill="var(--color-border-default)"
        />

        {/* "Now" marker at center */}
        <line
          x1={timeToX(0)}
          y1={centerY - 30}
          x2={timeToX(0)}
          y2={centerY + 30}
          stroke="var(--color-text-muted)"
          strokeWidth="2"
          strokeDasharray="4"
        />
        <text
          x={timeToX(0)}
          y={centerY - 40}
          fill="var(--color-text-muted)"
          fontSize="10"
          textAnchor="middle"
          fontFamily="monospace"
        >
          {t("aui:components.timeline.now")}
        </text>

        {/* Events */}
        {eventsToShow.map((event, idx) => {
          if (event.type === "point") {
            const isHovered = hoveredEvent === idx && complexity === "high";
            return (
              <g key={idx}>
                <circle
                  cx={timeToX(event.time)}
                  cy={centerY}
                  r={isHovered ? "12" : "8"}
                  fill={event.color}
                  className={
                    complexity === "high"
                      ? "cursor-pointer transition-all"
                      : "animate-pulse"
                  }
                  onMouseEnter={() =>
                    complexity === "high" && setHoveredEvent(idx)
                  }
                  onMouseLeave={() =>
                    complexity === "high" && setHoveredEvent(null)
                  }
                  style={{ transition: "r 0.2s" }}
                />
                <text
                  x={timeToX(event.time)}
                  y={centerY + 40}
                  fill={event.color}
                  fontSize="12"
                  textAnchor="middle"
                  fontWeight="bold"
                >
                  {event.label}
                </text>
                {/* Tooltip for L3 */}
                {isHovered && event.tooltip && (
                  <g>
                    <rect
                      x={timeToX(event.time) - 70}
                      y={centerY - 60}
                      width="140"
                      height="30"
                      fill="var(--color-surface-raised)"
                      stroke={event.color}
                      strokeWidth="1"
                      rx="4"
                    />
                    <text
                      x={timeToX(event.time)}
                      y={centerY - 40}
                      fill="var(--color-text-primary)"
                      fontSize="10"
                      textAnchor="middle"
                    >
                      {event.tooltip}
                    </text>
                  </g>
                )}
              </g>
            );
          } else if (event.type === "range" && complexity === "high") {
            return (
              <g key={idx}>
                <rect
                  x={timeToX(event.start)}
                  y={centerY - 8}
                  width={timeToX(event.end) - timeToX(event.start)}
                  height="16"
                  fill={event.color}
                  opacity="0.3"
                  rx="4"
                />
                <text
                  x={timeToX((event.start + event.end) / 2)}
                  y={centerY - 20}
                  fill={event.color}
                  fontSize="11"
                  textAnchor="middle"
                  fontStyle="italic"
                >
                  {event.label}
                </text>
              </g>
            );
          }
          return null;
        })}

        {/* Time labels */}
        <text
          x={padding}
          y={centerY + 60}
          fill="var(--color-text-muted)"
          fontSize="10"
          textAnchor="middle"
        >
          {t("aui:components.timeline.past")}
        </text>
        <text
          x={width - padding}
          y={centerY + 60}
          fill="var(--color-text-muted)"
          fontSize="10"
          textAnchor="middle"
        >
          {t("aui:components.timeline.future")}
        </text>
      </svg>

      {complexity !== "medium" && (
        <div className="mt-6 pt-4 border-t border-border">
          <p className="text-xs text-text-muted font-mono">
            💡{" "}
            <span className="text-text-secondary">
              {t("aui:components.timeline.hoverHint")}
            </span>
          </p>
        </div>
      )}
      {complexity === "medium" && (
        <div className="mt-4 bg-surface-raised border border-border rounded p-3">
          <p className="text-xs text-status-info-fg mb-2 font-mono uppercase tracking-wider">
            {t("aui:components.timeline.simplifiedTitle")}
          </p>
          <p className="text-xs text-text-secondary">
            {t("aui:components.timeline.simplifiedDescription")}
          </p>
        </div>
      )}
    </div>
  );
};

export default TenseTimeline;
