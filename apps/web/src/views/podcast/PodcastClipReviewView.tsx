import { useEffect } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import { parseReviewPodcastLocation } from "@noquitlingo/shared";
import { useOptionalToast } from "../../components/ui/Toast";
import { Navigate, useSearchParams } from "react-router-dom";
import { PodcastEpisodeReviewWorkspace } from "./PodcastEpisodeReviewWorkspace";

export default function PodcastClipReviewView() {
  const [params] = useSearchParams();
  const route = parseReviewPodcastLocation(params);
  const toast = useOptionalToast();
  const { t } = useI18n();
  useEffect(() => {
    if (route.invalid)
      toast?.addToast(
        t("learning:reviewWorkspace.selectionUnavailable"),
        "info",
      );
  }, [route.invalid, toast, t]);
  if (route.invalid) return <Navigate replace to={route.returnTo} />;
  return (
    <PodcastEpisodeReviewWorkspace
      key={route.episodeId}
      episodeId={route.episodeId}
      initialClipId={route.initialClipId}
      query={route.query}
      scope={route.scope}
      returnTo={route.returnTo}
    />
  );
}
