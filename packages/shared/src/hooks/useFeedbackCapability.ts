import { useState } from "react";
import { authService } from "@lumoralingo/api";
import {
  refreshClientCapabilities,
  useClientCapabilities,
} from "../client-policy/runtime";

/** A disabled offer is a settled answer; transport failures remain retryable. */
export function useFeedbackCapability(scope: string | null) {
  const admitted = !!scope && scope === authService.getSessionScope();
  const capabilities = useClientCapabilities(admitted);
  const feedback = capabilities?.features.feedback;
  const [retrying, setRetrying] = useState(false);
  const error = admitted && capabilities === null;
  return {
    data:
      admitted && !capabilities
        ? null
        : { ...feedback, enabled: feedback?.state === "available" },
    error,
    retrying,
    reload: async () => {
      if (!error || retrying || scope !== authService.getSessionScope()) return;
      setRetrying(true);
      try {
        await refreshClientCapabilities();
      } finally {
        setRetrying(false);
      }
    },
  };
}
