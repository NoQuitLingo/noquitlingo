import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { audiobookApi } from "@lumoralingo/api";
import { mobileRoutes } from "../../../navigation/routes";
import {
  AudiobookLibraryContent,
  AudiobookLibraryErrorState,
  AudiobookLibraryLoadingState,
} from "./AudiobookLibraryParts";

export default function AudiobookTabScreen() {
  const router = useRouter();

  const { data, isLoading, error } = useQuery({
    queryKey: ["audiobook", "library"],
    queryFn: () => audiobookApi.list(),
  });

  if (isLoading) {
    return <AudiobookLibraryLoadingState />;
  }

  if (error) {
    return <AudiobookLibraryErrorState />;
  }

  const books = data || [];

  const openBook = (bookId: string) => {
    router.push(mobileRoutes.audiobookPlayer(bookId) as never);
  };

  return <AudiobookLibraryContent books={books} onOpenBook={openBook} />;
}
