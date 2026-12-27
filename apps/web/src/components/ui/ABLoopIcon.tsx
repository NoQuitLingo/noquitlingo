import { AB_LOOP_ICON, type ABLoopIconMark } from "@noquitlingo/shared";

export function ABLoopIcon({
  mark,
  size = AB_LOOP_ICON.toolbarSize,
  emphasized = false,
}: {
  mark: ABLoopIconMark;
  size?: number;
  emphasized?: boolean;
}) {
  const { arrowPath, viewBoxSize, strokeWidth, letterSize } = AB_LOOP_ICON;
  return (
    <svg
      aria-hidden="true"
      className={emphasized ? "shrink-0 text-text-primary" : "shrink-0"}
      width={size}
      height={size}
      viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}
    >
      <path
        d={arrowPath}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <text
        x={viewBoxSize / 2}
        y="15.25"
        textAnchor="middle"
        fill="currentColor"
        fontSize={letterSize}
        fontWeight="600"
      >
        {mark}
      </text>
    </svg>
  );
}
