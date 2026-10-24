import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { View } from "react-native";
import { getMobileClientCache } from "../../../lib/mobileClientCache";

type Presentation = (
  dismiss: () => void,
  isCurrent: () => boolean,
) => ReactNode;
const BookFinaleContext = createContext<
  ((render: Presentation) => void) | null
>(null);

/** The native modal must belong to the app shell, not the popped Reading stack. */
export function BookFinaleProvider({ children }: { children: ReactNode }) {
  const cache = getMobileClientCache();
  const admission = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    () => cache.getAdmission(),
    () => cache.getAdmission(),
  );
  type PresentationOwner = { admission: typeof admission; content: ReactNode };
  const [owner, setOwner] = useState<PresentationOwner | null>(null);
  const current = useRef<PresentationOwner | null>(null);
  const active = owner?.admission === admission ? owner : null;
  const present = useCallback(
    (render: Presentation) => {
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
  return (
    <BookFinaleContext.Provider value={present}>
      <View
        style={{ flex: 1 }}
        pointerEvents={active ? "none" : "auto"}
        accessibilityElementsHidden={Boolean(active)}
        importantForAccessibility={active ? "no-hide-descendants" : "auto"}
        testID="book-finale-underlay"
      >
        {children}
      </View>
      {active?.content}
    </BookFinaleContext.Provider>
  );
}
export const useBookFinale = () => useContext(BookFinaleContext);
