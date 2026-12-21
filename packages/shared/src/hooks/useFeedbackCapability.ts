import { authService } from "@lumoralingo/api";
import {
  getClientCapabilitiesSnapshot,
  useClientCapabilities,
  useContinuingClientOffer,
} from "../client-policy/runtime";

/** A draft can stay open during discovery loss, but submitting needs an offer. */
export function useFeedbackCapability(scope: string | null, editing = false) {
  const admitted = !!scope && scope === authService.getSessionScope();
  const capabilities = useClientCapabilities(admitted);
  const feedback = capabilities?.features.feedback;
  const enabled = feedback?.state === "available";
  const keepOpen = useContinuingClientOffer(
    enabled,
    admitted && editing ? scope : null,
  );
  return {
    data: admitted && !capabilities ? null : { ...feedback, enabled },
    keepOpen,
    canSubmit: () =>
      enabled &&
      scope === authService.getSessionScope() &&
      getClientCapabilitiesSnapshot()?.features.feedback?.state === "available",
  };
}
