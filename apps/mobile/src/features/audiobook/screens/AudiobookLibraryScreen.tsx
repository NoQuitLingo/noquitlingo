import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { audiobookApi } from "@lumoralingo/api";
import { mobileRoutes } from "../../../navigation/routes";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";
import {
  AudiobookLibraryContent,
  AudiobookLibraryErrorState,
  AudiobookLibraryLoadingState,
} from "./AudiobookLibraryParts";

export default function AudiobookTabScreen() {
  const router = useRouter();

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["audiobook", "library"],
    queryFn: () => audiobookApi.list(),
  });

  useEffect(() => {
    if (!error) return;
    reportMobileActionFailure(error, {
      operation: "audiobook.library.load",
    });
  }, [error]);

  if (isLoading) {
    return <AudiobookLibraryLoadingState />;
  }

  if (error) {
    return <AudiobookLibraryErrorState onRetry={() => void refetch()} />;
  }

  const books = data || [];

  const openBook = (bookId: string) => {
    router.push(mobileRoutes.audiobookPlayer(bookId) as never);
  };

  return <AudiobookLibraryContent books={books} onOpenBook={openBook} />;
}
