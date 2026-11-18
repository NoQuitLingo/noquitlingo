import { useEffect, useState } from "react";

/** Keep quick local commits spinner-free without delaying completion or disabling. */
export function useDelayedPending(pending: boolean, delayMs = 180) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!pending) {
      setVisible(false);
      return;
    }
    const timer = setTimeout(() => setVisible(true), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs, pending]);
  return pending && visible;
}
