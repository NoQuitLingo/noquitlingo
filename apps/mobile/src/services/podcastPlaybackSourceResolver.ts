import type { PodcastEpisode } from "@lumoralingo/api";
import type { DownloadedEpisode } from "@lumoralingo/store";
import {
  assertSecurePodcastAudioUrl,
  isInsecurePodcastAudioError,
} from "@lumoralingo/shared/podcast-media";
import { getInfoAsync } from "expo-file-system/legacy";

import { getScopedPodcastDownload } from "../features/podcast/downloadScope";
import {
  buildPodcastBackendProxyPlaybackUri,
  buildPodcastBackendProxyPlaybackUriMap,
} from "../utils/podcastProxyUrl";

export type PodcastPlaybackSourceKind = "direct" | "local" | "proxy";

export interface PodcastPlaybackSourceResolution {
  kind: PodcastPlaybackSourceKind;
  localAudioUri: string | null;
  uri: string | null;
}

type PodcastDownloadMap = Record<string, DownloadedEpisode>;

type PodcastPlaybackSourceResolverDependencies = {
  buildProxyUri: (episodeId: number) => Promise<string>;
  buildProxyUriMap: (episodeIds: number[]) => Promise<Map<number, string>>;
  getFileInfo: (path: string) => Promise<{ exists: boolean }>;
};

type SharedResolverOptions = {
  dependencies?: Partial<PodcastPlaybackSourceResolverDependencies>;
  downloadScopeId: string;
  downloads: PodcastDownloadMap;
  // A lazy decision lets retained audio win without waiting on server policy.
  proxyPlaybackEnabled: boolean | (() => Promise<boolean>);
  proxyPlaybackUriMap?: Map<number, string>;
};

export type ResolvePodcastPlaybackSourceOptions = SharedResolverOptions & {
  episode: PodcastEpisode;
  proxyPrefetchEpisodes?: PodcastEpisode[];
};

export type ResolvePodcastPlaybackSourceMapOptions = SharedResolverOptions & {
  episodes: PodcastEpisode[];
};

const defaultDependencies: PodcastPlaybackSourceResolverDependencies = {
  buildProxyUri: buildPodcastBackendProxyPlaybackUri,
  buildProxyUriMap: buildPodcastBackendProxyPlaybackUriMap,
  getFileInfo: (path) => getInfoAsync(path),
};

function resolveDependencies(
  overrides?: Partial<PodcastPlaybackSourceResolverDependencies>,
): PodcastPlaybackSourceResolverDependencies {
  return { ...defaultDependencies, ...overrides };
}

function getUniqueEpisodeIds(episodes: PodcastEpisode[]) {
  return Array.from(
    new Set(
      episodes
        .map((episode) => Number(episode.id))
        .filter((episodeId) => Number.isFinite(episodeId) && episodeId > 0),
    ),
  );
}

async function resolveLocalAudioUri({
  dependencies,
  downloadScopeId,
  downloads,
  episode,
}: {
  dependencies: PodcastPlaybackSourceResolverDependencies;
  downloadScopeId: string;
  downloads: PodcastDownloadMap;
  episode: PodcastEpisode;
}) {
  const download = getScopedPodcastDownload(
    downloads,
    episode.id,
    downloadScopeId,
  );
  if (!download) return null;

  const fileInfo = await dependencies.getFileInfo(download.localPath);
  return fileInfo.exists ? download.localPath : null;
}

function mergeProxyUris(
  target: Map<number, string>,
  source: Map<number, string>,
) {
  for (const [episodeId, uri] of source) {
    target.set(episodeId, uri);
  }
}

function resolveProxyPlaybackEnabled(
  enabled: SharedResolverOptions["proxyPlaybackEnabled"],
) {
  return typeof enabled === "function" ? enabled() : enabled;
}

export async function resolvePodcastPlaybackSource({
  dependencies: dependencyOverrides,
  downloadScopeId,
  downloads,
  episode,
  proxyPlaybackEnabled,
  proxyPlaybackUriMap = new Map(),
  proxyPrefetchEpisodes,
}: ResolvePodcastPlaybackSourceOptions): Promise<PodcastPlaybackSourceResolution> {
  const dependencies = resolveDependencies(dependencyOverrides);
  const localAudioUri = await resolveLocalAudioUri({
    dependencies,
    downloadScopeId,
    downloads,
    episode,
  });
  if (localAudioUri) {
    return { kind: "local", localAudioUri, uri: localAudioUri };
  }

  if (episode.audio_url) assertSecurePodcastAudioUrl(episode.audio_url);

  if (await resolveProxyPlaybackEnabled(proxyPlaybackEnabled)) {
    let proxyUri = proxyPlaybackUriMap.get(episode.id);
    if (!proxyUri && proxyPrefetchEpisodes) {
      const fetchedProxyUris = await dependencies.buildProxyUriMap(
        getUniqueEpisodeIds(
          proxyPrefetchEpisodes.filter((item) => {
            try {
              assertSecurePodcastAudioUrl(item.audio_url);
              return true;
            } catch {
              return false;
            }
          }),
        ),
      );
      mergeProxyUris(proxyPlaybackUriMap, fetchedProxyUris);
      proxyUri = proxyPlaybackUriMap.get(episode.id);
    }
    proxyUri ||= await dependencies.buildProxyUri(episode.id);
    return { kind: "proxy", localAudioUri: null, uri: proxyUri };
  }

  return {
    kind: "direct",
    localAudioUri: null,
    uri: episode.audio_url || null,
  };
}

export async function resolvePodcastPlaybackSourceMap({
  dependencies: dependencyOverrides,
  downloadScopeId,
  downloads,
  episodes,
  proxyPlaybackEnabled,
  proxyPlaybackUriMap = new Map(),
}: ResolvePodcastPlaybackSourceMapOptions): Promise<Map<number, string>> {
  const dependencies = resolveDependencies(dependencyOverrides);
  const uris = new Map<number, string>();
  const remoteEpisodes: PodcastEpisode[] = [];

  for (const episode of episodes) {
    const localAudioUri = await resolveLocalAudioUri({
      dependencies,
      downloadScopeId,
      downloads,
      episode,
    });
    if (localAudioUri) {
      uris.set(episode.id, localAudioUri);
      continue;
    }

    try {
      if (episode.audio_url) assertSecurePodcastAudioUrl(episode.audio_url);
    } catch (error) {
      if (isInsecurePodcastAudioError(error)) continue;
      throw error;
    }

    remoteEpisodes.push(episode);
  }

  if (remoteEpisodes.length === 0) return uris;

  const proxyEnabled = await resolveProxyPlaybackEnabled(proxyPlaybackEnabled);
  const remoteProxyEpisodeIds: number[] = [];
  for (const episode of remoteEpisodes) {
    if (proxyEnabled) {
      const proxyUri = proxyPlaybackUriMap.get(episode.id);
      if (proxyUri) {
        uris.set(episode.id, proxyUri);
      } else {
        remoteProxyEpisodeIds.push(episode.id);
      }
      continue;
    }

    if (episode.audio_url) {
      uris.set(episode.id, episode.audio_url);
    }
  }

  if (remoteProxyEpisodeIds.length > 0) {
    const fetchedProxyUris = await dependencies.buildProxyUriMap(
      remoteProxyEpisodeIds,
    );
    mergeProxyUris(proxyPlaybackUriMap, fetchedProxyUris);
    mergeProxyUris(uris, fetchedProxyUris);
  }

  return uris;
}
