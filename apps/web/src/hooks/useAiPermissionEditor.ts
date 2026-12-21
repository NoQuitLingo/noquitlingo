import { useContext } from "react";
import { useAiConsentEditor } from "@lumoralingo/shared";
import { ConsentContext, useAiPermissions } from "./useAiPermissions";

export function useAiPermissionEditor() {
  return useAiConsentEditor(
    useAiPermissions(),
    useContext(ConsentContext),
    false,
  );
}
