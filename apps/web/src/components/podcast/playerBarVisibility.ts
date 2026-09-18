type PlayerBarVisibilityInput = {
  pathname: string;
  hasEpisode: boolean;
  showMobileHub: boolean;
  isUnifiedPlayerRoute: boolean;
};

export function isAuthRoutePath(pathname: string): boolean {
  return pathname === "/login" || pathname === "/register";
}

export function shouldRenderPlayerBar(
  input: PlayerBarVisibilityInput,
): boolean {
  if (isAuthRoutePath(input.pathname)) {
    return false;
  }
  if (input.isUnifiedPlayerRoute) {
    return false;
  }
  if (!input.hasEpisode && !input.showMobileHub) {
    return false;
  }
  return true;
}

export function shouldReservePlayerNoticeClearance({
  hasEpisode,
  playerBarVisible,
}: {
  hasEpisode: boolean;
  playerBarVisible: boolean;
}): boolean {
  return hasEpisode && playerBarVisible;
}
