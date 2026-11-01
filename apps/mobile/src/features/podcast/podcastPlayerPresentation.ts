/** The retained player surface is a sibling of the native stack. UIKit modals
 * would intercept its touches; a window-level portal would instead detach its
 * native sheets from their presenting view controller. Keep iOS in the stack.
 * Pop native routes before return motion, then measure the visible mini target.
 * Keep that navigation commit out of the flight and its landing/input handoff.
 */
export function getPodcastPlayerPresentation(platform: string) {
  const usesCard = platform === "ios";
  return {
    presentation: usesCard ? ("card" as const) : ("transparentModal" as const),
    navigateOnReturnStart: usesCard || platform === "android",
  };
}
