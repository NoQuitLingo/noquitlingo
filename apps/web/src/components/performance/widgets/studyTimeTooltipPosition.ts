interface TooltipTriggerRect {
  left: number;
  top: number;
  width: number;
}

interface StudyTimeTooltipPositionInput {
  triggerRect: TooltipTriggerRect;
  viewportWidth: number;
  viewportHeight: number;
  tooltipWidth?: number;
  tooltipHeight?: number;
  viewportMargin?: number;
  topOffset?: number;
}

const STUDY_TIME_TOOLTIP_WIDTH = 140;
const STUDY_TIME_TOOLTIP_ESTIMATED_HEIGHT = 188;
const STUDY_TIME_TOOLTIP_VIEWPORT_MARGIN = 12;
const STUDY_TIME_TOOLTIP_TOP_OFFSET = -24;

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

export const getStudyTimeTooltipPosition = ({
  triggerRect,
  viewportWidth,
  viewportHeight,
  tooltipWidth = STUDY_TIME_TOOLTIP_WIDTH,
  tooltipHeight = STUDY_TIME_TOOLTIP_ESTIMATED_HEIGHT,
  viewportMargin = STUDY_TIME_TOOLTIP_VIEWPORT_MARGIN,
  topOffset = STUDY_TIME_TOOLTIP_TOP_OFFSET,
}: StudyTimeTooltipPositionInput) => {
  const preferredLeft = triggerRect.left + triggerRect.width / 2;
  const canFitHorizontally = viewportWidth >= tooltipWidth + viewportMargin * 2;
  const minLeft = canFitHorizontally
    ? tooltipWidth / 2 + viewportMargin
    : viewportWidth / 2;
  const maxLeft = canFitHorizontally
    ? viewportWidth - tooltipWidth / 2 - viewportMargin
    : viewportWidth / 2;

  const preferredTop = triggerRect.top + topOffset;
  const maxTop = Math.max(
    viewportMargin,
    viewportHeight - viewportMargin - tooltipHeight,
  );

  return {
    left: clamp(preferredLeft, minLeft, maxLeft),
    top: clamp(preferredTop, viewportMargin, maxTop),
  };
};
