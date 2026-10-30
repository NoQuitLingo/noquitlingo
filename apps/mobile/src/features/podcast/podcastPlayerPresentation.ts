/** The retained player surface is a sibling of the native stack. UIKit modals
 * would intercept its touches; a window-level portal would instead detach its
 * native sheets from their presenting view controller. Keep iOS in the stack.
 * Pop an iOS card at the start of the return flight so Home is visible beneath
 * the retained surface and flying artwork, rather than an empty pushed screen.
 */
export function getPodcastPlayerPresentation(platform: string) {
  const usesCard = platform === "ios";
  return {
    presentation: usesCard ? ("card" as const) : ("transparentModal" as const),
    navigateOnReturnStart: usesCard,
  };
}
