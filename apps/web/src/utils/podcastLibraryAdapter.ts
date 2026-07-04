import * as podcastApi from "../api/podcast";
import type { DesktopSettingsSnapshot } from "./desktopBridge";

export interface PodcastLibraryFeed {
  id: number;
  title: string;
  author?: string | null;
  image_url?: string | null;
  rss_url?: string | null;
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
    version?: string | null;
  } | null;
  episode_count?: number;
}

export interface PodcastOpmlImportProgress {
  type?: string;
  current?: number;
  total?: number;
  title?: string;
}

export interface PodcastOpmlImportReport {
  imported: number;
  skipped: number;
  failed: number;
  total: number;
  errors?: Array<{
    title?: string;
    rss_url: string;
    error: string;
  }>;
}

export interface PodcastRecentlyPlayedItem {
  episode: {
    id: number;
    title: string;
    audio_url: string;
    image_url?: string | null;
    artwork?: {
      thumbnail_url?: string | null;
      image_url?: string | null;
      version?: string | null;
    } | null;
    duration_seconds?: number;
    position_seconds?: number;
    progress_percent?: number | null;
    is_finished?: boolean;
  };
  feed: {
    id: number;
    title: string;
    image_url?: string | null;
    artwork?: {
      thumbnail_url?: string | null;
      image_url?: string | null;
      version?: string | null;
    } | null;
  };
  last_played_at?: string | null;
}

export const podcastLibraryAdapter = {
  async getSubscriptions(
    settings?: DesktopSettingsSnapshot | null,
  ): Promise<PodcastLibraryFeed[]> {
    void settings;
    return podcastApi.getSubscriptions() as Promise<PodcastLibraryFeed[]>;
  },

  async importOpmlFile(
    file: File,
    onProgress?: (progress: PodcastOpmlImportProgress) => void,
    settings?: DesktopSettingsSnapshot | null,
  ): Promise<PodcastOpmlImportReport> {
    void settings;
    return podcastApi.importOPMLStreaming(file, onProgress);
  },

  async exportOpml(
    settings?: DesktopSettingsSnapshot | null,
  ): Promise<Blob> {
    void settings;
    return podcastApi.exportOPML();
  },

  async getRecentlyPlayed(
    limit = 10,
    settings?: DesktopSettingsSnapshot | null,
  ): Promise<PodcastRecentlyPlayedItem[]> {
    void settings;
    return podcastApi.getRecentlyPlayed(limit) as Promise<
      PodcastRecentlyPlayedItem[]
    >;
  },

  async unsubscribe(
    feedId: number,
    settings?: DesktopSettingsSnapshot | null,
  ): Promise<void> {
    void settings;
    await podcastApi.unsubscribeFromPodcast(feedId);
  },
};
