import { usePdfReadModel } from "@lumoralingo/shared/pdf-reader";
import { useI18n } from "@lumoralingo/i18n/react";
import { authFetch } from "../../api/auth";
import { getWebPageProgressStore } from "../../lib/webPageProgress";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";

export function useWebPdfReadModel(sourceId: string) {
  const { locale } = useI18n();
  return usePdfReadModel({
    cache: getWebClientCache(),
    request: authFetch,
    progressStore: getWebPageProgressStore(),
    queryClient: getWebClientReadQueryClient(),
    sourceId,
    locale,
  });
}
