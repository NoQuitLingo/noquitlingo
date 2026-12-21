import { useCallback, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

const historyIndex = (): number | null => {
  const index: unknown = window.history.state?.idx;
  return typeof index === "number" && Number.isInteger(index) && index >= 0
    ? index
    : null;
};

/** The Reading route owns its entry boundary; chapter history is internal. */
export function useReadingFlowNavigation() {
  const location = useLocation();
  const navigate = useNavigate();
  const [entryIndex] = useState(() => {
    const current = historyIndex();
    const saved: unknown = location.state?.readingEntryIndex;
    return typeof saved === "number" &&
      Number.isInteger(saved) &&
      saved >= 0 &&
      current !== null &&
      saved <= current
      ? saved
      : current;
  });

  const openChapter = useCallback(
    (sourceId: string) => {
      const query = new URLSearchParams(location.search);
      query.set("source_id", sourceId);
      navigate(
        { pathname: location.pathname, search: query.toString() },
        {
          // Persist the boundary through chapter navigation and page reloads.
          state: { ...location.state, assistantPassage: undefined, readingEntryIndex: entryIndex },
        },
      );
    },
    [entryIndex, location.pathname, location.search, location.state, navigate],
  );

  const exitReading = useCallback(() => {
    const current = historyIndex();
    if (
      entryIndex !== null &&
      entryIndex > 0 &&
      current !== null &&
      current >= entryIndex
    ) {
      navigate(entryIndex - current - 1);
      return;
    }
    // A directly opened Reading URL has no preceding in-app screen.
    navigate("/nav", { replace: true });
  }, [entryIndex, navigate]);

  return { openChapter, exitReading };
}
