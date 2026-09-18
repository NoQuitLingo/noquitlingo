import { useEffect } from "react";
import { useRouter } from "expo-router";
import { authFetch } from "@lumoralingo/api";
import { useAudiobookLibraryReadModel } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { message } from "@lumoralingo/i18n";
import { showRefreshNotice } from "../../../components/ui/nativeNotice";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { useManualRefresh } from "../../../hooks/useManualRefresh";
import { mobileRoutes } from "../../../navigation/routes";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";
import { useMobileContentUploadActions } from "../../content-upload/MobileContentUploadProvider";
import {
  AudiobookLibraryContent,
  AudiobookLibraryErrorState,
  AudiobookLibraryLoadingState,
} from "./AudiobookLibraryParts";

export default function AudiobookTabScreen() {
  const router = useRouter();
  const { locale } = useI18n();
  const { chooseFiles } = useMobileContentUploadActions();
  const { data, actions } = useAudiobookLibraryReadModel({
    cache: getMobileClientCache(),
    request: authFetch,
    locale,
  });
  const error = data.failure;
  const manualRefresh = useManualRefresh(
    actions.refresh,
    getMobileClientCache().getScope(),
    () => showRefreshNotice(message("common:refreshFailures.library")),
  );

  useEffect(() => {
    if (!error) return;
    reportMobileActionFailure(error, {
      operation: "audiobook.library.load",
    });
  }, [error]);

  if (data.isLoading && !data.hasContent) {
    return <AudiobookLibraryLoadingState />;
  }

  if (error && !data.hasContent) {
    return (
      <AudiobookLibraryErrorState onRetry={() => void actions.refresh()} />
    );
  }

  const openBook = (bookId: string) => {
    router.push(mobileRoutes.audiobookPlayer(bookId) as never);
  };

  return (
    <AudiobookLibraryContent
      books={data.books}
      onAddFile={() => void chooseFiles()}
      onOpenBook={openBook}
      refreshing={manualRefresh.refreshing}
      onRefresh={() => void manualRefresh.refresh()}
    />
  );
}
