import { useAiConsentEditor } from "@lumoralingo/shared";
import { refreshMobileQueryConnectivity } from "../../lib/queryLifecycle";
import { mobilePolicy, useAiPermissions } from "./useAiPermissions";

export function useAiConsent() {
  const session = useAiPermissions();
  const editor = useAiConsentEditor(session, mobilePolicy, true);
  return {
    ...editor,
    failed: !editor.data && session.query.isError,
    reload() {
      refreshMobileQueryConnectivity();
      void session.query.refetch();
    },
  };
}
