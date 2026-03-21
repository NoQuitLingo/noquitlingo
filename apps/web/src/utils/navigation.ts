import type { NavigateFunction } from "react-router-dom";

export function navigateBackOr(
  navigate: NavigateFunction,
  fallbackPath = "/nav",
) {
  const state = window.history.state as { idx?: number } | null;
  const idx = typeof state?.idx === "number" ? state.idx : null;

  if ((idx !== null && idx > 0) || window.history.length > 1) {
    navigate(-1);
    return;
  }

  navigate(fallbackPath);
}

export function navigateToAudiobookLibrary(navigate: NavigateFunction) {
  navigate("/audiobook", { replace: true });
}
