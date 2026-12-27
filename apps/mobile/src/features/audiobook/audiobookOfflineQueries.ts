import { queryOptions } from "@tanstack/react-query";
import { authService, type AudiobookContentOrigin } from "@noquitlingo/api";
import { audiobookDownloadService } from "../../services/AudiobookDownloadService";
import { audiobookProgressService } from "../../services/AudiobookProgressService";

/** These reads begin on disk, so React Query must not wait for connectivity. */
export function audiobookDownloadsQueryOptions(
  bookId?: string,
  generation = 0,
) {
  return queryOptions({
    queryKey: [
      "audiobook-mobile-downloads",
      authService.getSessionScope(),
      bookId,
      generation,
    ],
    queryFn: async () => {
      const records = await audiobookDownloadService.list();
      return bookId
        ? records.filter((record) => record.parentId === bookId)
        : records;
    },
    networkMode: "always",
    staleTime: 0,
    gcTime: 60_000,
    retry: false,
  });
}

export function audiobookProgressQueryOptions(
  bookId: string,
  origin: AudiobookContentOrigin,
) {
  return queryOptions({
    queryKey: [
      "audiobook-progress",
      bookId,
      origin,
      authService.getSessionScope(),
    ],
    queryFn: ({ signal }) =>
      audiobookProgressService.load({ bookId, origin, signal }),
    networkMode: "always",
    retry: false,
  });
}
