import { useAiFeaturePermission } from "../ai-consent/useAiPermissions";
import { useRealtimeDictation } from "./useRealtimeDictation";

export function useLookupDictation(
  options: Omit<Parameters<typeof useRealtimeDictation>[0], "permission">,
) {
  const permission = useAiFeaturePermission("dictation");
  return useRealtimeDictation({ ...options, permission });
}
