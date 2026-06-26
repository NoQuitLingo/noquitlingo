import {
  useWordExplainer as useSharedWordExplainer,
  type UseWordExplainerOptions,
} from "@lumoralingo/shared";

import { useGlobalState } from "../context/GlobalContext";

export function useWordExplainer(options: UseWordExplainerOptions = {}) {
  const {
    state: { settings },
  } = useGlobalState();

  return useSharedWordExplainer({
    ...options,
    dictionarySourceIds:
      options.dictionarySourceIds ?? settings.enabledDictionarySourceIds,
  });
}

export default useWordExplainer;
