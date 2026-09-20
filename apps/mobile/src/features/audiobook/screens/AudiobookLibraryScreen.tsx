import { useEffect, useMemo, useState } from "react";
import { useRouter } from "expo-router";
import { authFetch, type AudiobookLibraryItem } from "@lumoralingo/api";
import { useAudiobookLibraryReadModel } from "@lumoralingo/shared";
import { useCurrentUser } from "@lumoralingo/store";
import { useQuery } from "@tanstack/react-query";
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
import { AudiobookFeedSubscribeModal } from "./AudiobookFeedSubscribeModal";
import { subscribeMobileAudiobookDownloads } from "../../../services/AudiobookDownloadService";
import { audiobookDownloadsQueryOptions } from "../audiobookOfflineQueries";

export default function AudiobookTabScreen() {
  const router = useRouter();
  const { locale } = useI18n();
  const { chooseFiles } = useMobileContentUploadActions();
  const user = useCurrentUser();
  const [subscribeVisible, setSubscribeVisible] = useState(false);
  const [downloadGeneration, setDownloadGeneration] = useState(0);
  const { data, actions } = useAudiobookLibraryReadModel({
    cache: getMobileClientCache(),
    request: authFetch,
    locale,
  });
  const downloads = useQuery(
    audiobookDownloadsQueryOptions(undefined, downloadGeneration),
  );
  useEffect(
    () =>
      subscribeMobileAudiobookDownloads(() => {
        setDownloadGeneration((value) => value + 1);
      }),
    [],
  );
  const books = useMemo(() => {
    const byId = new Map(data.books.map((book) => [book.id, book]));
    const grouped = new Map<string, NonNullable<typeof downloads.data>>();
    for (const record of downloads.data ?? []) {
      const records = grouped.get(record.parentId) ?? [];
      records.push(record);
      grouped.set(record.parentId, records);
    }
    for (const [bookId, records] of grouped) {
      if (byId.has(bookId)) continue;
      const first = records[0];
      const retained: AudiobookLibraryItem = {
        id: bookId,
        title: first.parentTitle,
        author: first.creator ?? null,
        description: null,
        cover_image_url:
          records.find((record) => record.artworkStorageRef)
            ?.artworkStorageRef ?? null,
        track_count: first.chapterCount ?? records.length,
        transcript_status: records.every((record) => record.transcript)
          ? "completed"
          : "none",
        subscribed: false,
        feed_id: null,
        source_kind: "rss",
        provenance_label: "RSS",
      };
      byId.set(bookId, retained);
    }
    return [...byId.values()];
  }, [data.books, downloads.data]);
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

  if (data.isLoading && !data.hasContent && downloads.isLoading) {
    return <AudiobookLibraryLoadingState />;
  }

  if (error && books.length === 0) {
    return (
      <AudiobookLibraryErrorState onRetry={() => void actions.refresh()} />
    );
  }

  const openBook = (bookId: string) => {
    router.push(mobileRoutes.audiobookPlayer(bookId) as never);
  };

  return (
    <>
      <AudiobookLibraryContent
        books={books}
        onAddFile={user ? () => void chooseFiles() : undefined}
        onSubscribe={user ? () => setSubscribeVisible(true) : undefined}
        onOpenBook={openBook}
        refreshing={manualRefresh.refreshing}
        onRefresh={() => void manualRefresh.refresh()}
      />
      <AudiobookFeedSubscribeModal
        visible={subscribeVisible}
        onClose={() => setSubscribeVisible(false)}
        onSubscribed={(bookId) => {
          setSubscribeVisible(false);
          void actions.refresh();
          openBook(bookId);
        }}
      />
    </>
  );
}
