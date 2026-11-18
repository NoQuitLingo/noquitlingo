import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { getWebClientCache } from "../../lib/webClientCache";

import {
  BookFinaleContext,
  type BookFinalePresentation,
} from "./bookFinaleContext";

/** Only the ephemeral presentation outlives Reading; the destination is the real route. */
export function BookFinaleProvider({ children }: { children: ReactNode }) {
  const cache = getWebClientCache();
  const admission = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    () => cache.getAdmission(),
    () => cache.getAdmission(),
  );
  type PresentationOwner = { admission: typeof admission; content: ReactNode };
  const [owner, setOwner] = useState<PresentationOwner | null>(null);
  const current = useRef<PresentationOwner | null>(null);
  const underlay = useRef<HTMLDivElement>(null);
  const active = owner?.admission === admission ? owner : null;
  const present = useCallback(
    (render: BookFinalePresentation) => {
      if (!admission.scope || cache.getAdmission() !== admission) return;
      const next: PresentationOwner = { admission, content: null };
      const isCurrent = () =>
        current.current === next && cache.getAdmission() === admission;
      const dismiss = () => {
        if (current.current !== next) return;
        current.current = null;
        setOwner(null);
      };
      next.content = render(dismiss, isCurrent);
      current.current = next;
      setOwner(next);
    },
    [admission, cache],
  );
  useLayoutEffect(() => {
    if (current.current?.admission !== admission) {
      current.current = null;
      setOwner(null);
    }
    return () => {
      current.current = null;
    };
  }, [admission]);
  useLayoutEffect(() => {
    const node = underlay.current!;
    node.inert = Boolean(active);
    return () => {
      node.inert = false;
    };
  }, [active]);
  return (
    <BookFinaleContext.Provider value={present}>
      <div
        ref={underlay}
        style={{ display: "contents" }}
        data-testid="book-finale-underlay"
      >
        {children}
      </div>
      {active && createPortal(active.content, document.body)}
    </BookFinaleContext.Provider>
  );
}
