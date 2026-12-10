import type { LayoutRectangle } from "react-native";

export type CollocationInkBox = LayoutRectangle & { group: number };

export function layoutCollocationUnderlines(
  boxes: readonly (CollocationInkBox | null)[],
  scale: number,
  thickness: number,
) {
  const snap = (n: number) => Math.round(n * scale) / scale;
  const height = Math.max(1, Math.round(thickness * scale)) / scale;
  const bars: { left: number; top: number; width: number; height: number }[] =
    [];
  let run:
    | {
        group: number;
        left: number;
        right: number;
        bottom: number;
        bandTop: number;
        bandBottom: number;
      }
    | undefined;
  const flush = () => {
    if (!run) return;
    const left = snap(run.left);
    bars.push({
      left,
      top: snap(run.bottom) - height,
      width: snap(run.right) - left,
      height,
    });
    run = undefined;
  };
  for (const box of boxes) {
    if (!box) {
      flush();
      continue;
    }
    const right = box.x + box.width;
    const bottom = box.y + box.height;
    // Text baselines coincide, not box bottoms (e.g. italic or punctuation).
    // Intersect vertical bands so a taller token can't bridge two flex lines.
    if (
      run &&
      run.group === box.group &&
      box.y < run.bandBottom &&
      bottom > run.bandTop
    ) {
      run.left = Math.min(run.left, box.x);
      run.right = Math.max(run.right, right);
      run.bottom = Math.max(run.bottom, bottom);
      run.bandTop = Math.max(run.bandTop, box.y);
      run.bandBottom = Math.min(run.bandBottom, bottom);
    } else {
      flush();
      run = {
        group: box.group,
        left: box.x,
        right,
        bottom,
        bandTop: box.y,
        bandBottom: bottom,
      };
    }
  }
  flush();
  return bars;
}
