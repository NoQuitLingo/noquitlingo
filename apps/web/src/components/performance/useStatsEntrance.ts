import { useEffect, useRef, useState } from "react";

/** Visibility starts one entrance per visit; scrolling/foregrounding never re-arms it. */
export function useStatsEntrance(visitKey?: string, ready = true) {
  const ref = useRef<HTMLDivElement>(null);
  const [enteredKey, setEnteredKey] = useState<string>();
  const [reducedMotion, setReducedMotion] = useState(
    () =>
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true,
  );
  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!media) return;
    const update = () => setReducedMotion(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    const element = ref.current;
    if (!element || !ready || !visitKey || enteredKey === visitKey) return;
    if (reducedMotion || typeof IntersectionObserver === "undefined") {
      setEnteredKey(visitKey);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setEnteredKey(visitKey);
          observer.disconnect();
        }
      },
      { root: element.closest("[data-stats-scroll]"), threshold: 0 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [enteredKey, ready, reducedMotion, visitKey]);
  return { ref, entered: !visitKey || enteredKey === visitKey, reducedMotion };
}
