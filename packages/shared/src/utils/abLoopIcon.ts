export type ABLoopIconMark = "A" | "B" | "AB";

export const AB_LOOP_ICON = {
  toolbarSize: 16,
  viewBoxSize: 24,
  arrowPath:
    "M2 10.25v-1.5a4 4 0 0 1 4-4h16m-3.5-2.75 3.5 2.75-3.5 2.75M22 13.75v1.5a4 4 0 0 1-4 4H2m3.5 2.75-3.5-2.75 3.5-2.75",
  strokeWidth: 1.5, // One dp/px at toolbar size, like the adjacent 12px Repeat.
  letterSize: 9,
} as const;
