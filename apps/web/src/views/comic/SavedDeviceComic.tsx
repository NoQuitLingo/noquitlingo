import { useEffect, useState, type ReactNode } from "react";
import { useParams } from "react-router-dom";
import { authService } from "@noquitlingo/api";
import { useCacheAdmission } from "@noquitlingo/shared";
import { useInitialClientPolicyOutage } from "@noquitlingo/shared/client-policy";
import { restoreSavedDeviceComic } from "../../api/deviceComicOcr";
import { useGlobalState } from "../../context/GlobalContext";
import { getWebClientCache } from "../../lib/webClientCache";
import { useComicOcrProvider } from "../../utils/deviceComicOcr";
import { getComicSourceId } from "./comicReaderState";

type SavedComic = { itemId: string; title: string; revision: string };

type Props = {
  children: (comic: SavedComic) => ReactNode;
  fallback?: ReactNode;
};

export function SavedDeviceComic(props: Props) {
  const { itemId } = useParams();
  const { settings } = useGlobalState().state;
  const { scope, epoch } = useCacheAdmission(getWebClientCache());
  const device = useComicOcrProvider(scope) === "device";
  const outage = useInitialClientPolicyOutage();
  if (
    !scope ||
    !outage ||
    !device ||
    settings.betaFeaturesEnabled !== true ||
    authService.hasHostLocalSubject()
  )
    return props.fallback ?? null;

  // A remount discards the previous title and any pending read on withdrawal,
  // provider change or re-admission, even for the same account.
  return (
    <SavedComicCheck
      {...props}
      key={`${epoch}:${itemId ?? ""}`}
      scope={scope}
      itemId={itemId}
    />
  );
}

function SavedComicCheck({
  children,
  fallback = null,
  scope,
  itemId,
}: Props & { scope: string; itemId?: string }) {
  const [comic, setComic] = useState<SavedComic | null>();
  useEffect(() => {
    const controller = new AbortController();
    void restoreSavedDeviceComic(
      scope,
      itemId ? getComicSourceId(itemId) : undefined,
      controller.signal,
    )
      .catch(() => null)
      .then((result) => {
        if (!controller.signal.aborted) setComic(result);
      });
    return () => controller.abort();
  }, [scope, itemId]);
  if (comic === undefined) return null;
  return comic ? children(comic) : fallback;
}
