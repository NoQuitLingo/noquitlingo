import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

type LocalChange = "lookup" | "mastered";

/** Live membership and local edits are keyed by lexical term, not drawer row. */
export function useReadingLookupCount(
  sourceId: string,
  lookupTerms: readonly string[] | undefined,
  knownTerms: ReadonlySet<string>,
  legacyCountHint: number,
  learningLanguage: string | null,
) {
  const [localChanges, setLocalChanges] = useState(
    () => new Map<string, LocalChange>(),
  );
  useLayoutEffect(() => {
    setLocalChanges((prev) => (prev.size ? new Map() : prev));
  }, [sourceId, learningLanguage]);

  const serverTerms = useMemo(() => new Set(lookupTerms), [lookupTerms]);
  useEffect(() => {
    setLocalChanges((prev) => {
      let next: Map<string, LocalChange> | undefined;
      for (const [term, change] of prev) {
        if (change !== "lookup" || !serverTerms.has(term)) continue;
        (next ??= new Map(prev)).delete(term);
      }
      // Absence doesn't acknowledge mastery: a delayed lookup replay could
      // still surface the term. Keep confirmed mastery until Keep Learning.
      return next ?? prev;
    });
  }, [localChanges, serverTerms]);

  const count = useMemo(() => {
    if (!learningLanguage) return 0;
    let total = 0;
    for (const term of serverTerms) {
      if (!knownTerms.has(term) && localChanges.get(term) !== "mastered")
        total++;
    }
    for (const [term, change] of localChanges) {
      if (
        change === "lookup" &&
        !serverTerms.has(term) &&
        !knownTerms.has(term)
      )
        total++;
    }
    // Older servers and an offline core have no membership projection.
    return lookupTerms === undefined ? Math.max(total, legacyCountHint) : total;
  }, [
    knownTerms,
    learningLanguage,
    legacyCountHint,
    localChanges,
    lookupTerms,
    serverTerms,
  ]);

  const rememberLookup = useCallback((term: string) => {
    if (!term) return;
    setLocalChanges((prev) =>
      prev.has(term) ? prev : new Map(prev).set(term, "lookup"),
    );
  }, []);
  const forgetLookup = useCallback((term: string) => {
    setLocalChanges((prev) => {
      if (prev.get(term) !== "lookup") return prev;
      const next = new Map(prev);
      next.delete(term);
      return next;
    });
  }, []);
  const setMastered = useCallback((term: string, mastered: boolean) => {
    setLocalChanges((prev) => {
      const wasMastered = prev.get(term) === "mastered";
      if (wasMastered === mastered) return prev;
      const next = new Map(prev);
      if (mastered) next.set(term, "mastered");
      else next.delete(term);
      return next;
    });
  }, []);

  return { count, rememberLookup, forgetLookup, setMastered };
}
