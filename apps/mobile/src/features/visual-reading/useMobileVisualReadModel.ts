import { authFetch } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import { useComicReadModel, usePdfReadModel } from "@noquitlingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { mobilePageProgressStore } from "../../lib/mobilePageProgress";

function useVisualReadOptions(sourceId: string) {
  const { locale } = useI18n();
  return {
    cache: getMobileClientCache(),
    request: authFetch,
    progressStore: mobilePageProgressStore,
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
