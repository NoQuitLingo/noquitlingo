import { useEffect } from "react";
import { useRouter } from "expo-router";
import { authFetch } from "@lumoralingo/api";
import { useAudiobookLibraryReadModel } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { mobileRoutes } from "../../../navigation/routes";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";
import {
  AudiobookLibraryContent,
  AudiobookLibraryErrorState,
  AudiobookLibraryLoadingState,
} from "./AudiobookLibraryParts";

export default function AudiobookTabScreen() {
  const router = useRouter();
  const { locale } = useI18n();
  const { data, actions } = useAudiobookLibraryReadModel({
    cache: getMobileClientCache(),
    request: authFetch,
    locale,
  });
  const error = data.failure;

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
      onOpenBook={openBook}
      refreshFailed={Boolean(error)}
      refreshing={data.isRefreshing}
      onRefresh={() => void actions.refresh()}
    />
  );
}
