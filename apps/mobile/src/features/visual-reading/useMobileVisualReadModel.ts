import { authFetch } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { useComicReadModel, usePdfReadModel } from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";

function useVisualReadOptions(sourceId: string) {
  const { locale } = useI18n();
  return {
    cache: getMobileClientCache(),
    request: authFetch,
    sourceId,
    locale,
  };
}

export function useMobileComicReadModel(sourceId: string) {
  return useComicReadModel(useVisualReadOptions(sourceId));
}

export function useMobilePdfReadModel(sourceId: string) {
  return usePdfReadModel(useVisualReadOptions(sourceId));
}

export type MobileVisualReadModel =
  | ReturnType<typeof useMobileComicReadModel>
  | ReturnType<typeof useMobilePdfReadModel>;
