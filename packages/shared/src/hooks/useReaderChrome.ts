import { useCallback, useMemo, useState } from "react";
import { ReaderChromeTracker } from "../utils/readerChrome";

export function useReaderChrome(identity: string, locked = false) {
  const tracker = useMemo(() => new ReaderChromeTracker(), [identity]);
  const [snapshot, setSnapshot] = useState({ tracker, hidden: false });
  const publish = useCallback(() => {
    if (locked) tracker.show();
    setSnapshot((previous) =>
      previous.tracker === tracker && previous.hidden === tracker.hidden
        ? previous
        : { tracker, hidden: tracker.hidden },
    );
  }, [locked, tracker]);
  const scrollTo = useCallback(
    (offset: number, viewport?: number, userDriven = true) => {
      tracker.scrollTo(offset, viewport, userDriven);
      publish();
    },
    [publish, tracker],
  );
  const scrollBy = useCallback(
    (delta: number) => {
      tracker.scrollBy(delta);
      publish();
    },
    [publish, tracker],
  );
  const show = useCallback(() => {
    tracker.show();
    publish();
  }, [publish, tracker]);
  return {
    data: {
      hidden: !locked && snapshot.tracker === tracker && snapshot.hidden,
    },
    actions: { scrollTo, scrollBy, show },
  };
}
