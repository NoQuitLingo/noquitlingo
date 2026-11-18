import { useComicReadModel } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { authFetch } from "../../api/auth";
import { getWebPageProgressStore } from "../../lib/webPageProgress";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";

export function useWebComicReadModel(sourceId: string) {
  const { locale } = useI18n();
  return useComicReadModel({
    cache: getWebClientCache(),
    request: authFetch,
    progressStore: getWebPageProgressStore(),
    queryClient: getWebClientReadQueryClient(),
    sourceId,
    locale,
  });
}
