import { usePdfReadModel } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { authFetch } from "../../api/auth";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";

export function useWebPdfReadModel(sourceId: string) {
  const { locale } = useI18n();
  return usePdfReadModel({
    cache: getWebClientCache(),
    request: authFetch,
    queryClient: getWebClientReadQueryClient(),
    sourceId,
    locale,
  });
}
