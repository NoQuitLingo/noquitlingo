import { useContext } from "react";
import { useAiConsentEditor } from "@noquitlingo/shared";
import { ConsentContext, useAiPermissions } from "./useAiPermissions";

export function useAiPermissionEditor() {
  return useAiConsentEditor(
    useAiPermissions(),
    useContext(ConsentContext),
    false,
  );
}
