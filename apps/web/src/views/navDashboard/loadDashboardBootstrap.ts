interface ItemsResponse<T> {
  items?: T[];
}

export interface DashboardBootstrapFetchers<
  SubscriptionItem,
  DownloadItem,
  EpubCatalogItem,
  ContinueItem,
  PodcastFeedItem,
> {
  getSubscriptions: () => Promise<ItemsResponse<SubscriptionItem>>;
  getDownloads: () => Promise<ItemsResponse<DownloadItem>>;
  getEpubCatalog: () => Promise<ItemsResponse<EpubCatalogItem>>;
  getContinueItems: () => Promise<ItemsResponse<ContinueItem>>;
  getPodcastFeeds: () => Promise<
    PodcastFeedItem[] | ItemsResponse<PodcastFeedItem>
  >;
}

export interface DashboardCriticalData<
  ContinueItem,
> {
  continueItems: ContinueItem[];
}

export interface DashboardSourceData<SubscriptionItem, DownloadItem> {
  subscriptions: SubscriptionItem[];
  downloads: DownloadItem[];
}

export interface DashboardHomeBootstrapFetchers<
  ContinueItem,
  SourceSummary,
  PracticeToday,
> {
  getContinueItems: () => Promise<ItemsResponse<ContinueItem>>;
  getSourceSummary: () => Promise<SourceSummary>;
  getPracticeToday: () => Promise<PracticeToday>;
  getSubscriptions?: () => Promise<unknown>;
  getDownloads?: () => Promise<unknown>;
  getEpubCatalog?: () => Promise<unknown>;
  getPodcastFeeds?: () => Promise<unknown>;
}

const normalizeItems = <T>(value: ItemsResponse<T> | undefined): T[] =>
  Array.isArray(value?.items) ? value.items : [];

export const normalizePodcastFeeds = <PodcastFeedItem>(
  value: PodcastFeedItem[] | ItemsResponse<PodcastFeedItem> | undefined,
): PodcastFeedItem[] => {
  if (Array.isArray(value)) {
    return value;
  }
  return normalizeItems(value);
};

export function loadDashboardBootstrap<
  SubscriptionItem,
  DownloadItem,
  EpubCatalogItem,
  ContinueItem,
  PodcastFeedItem,
>(
  fetchers: DashboardBootstrapFetchers<
    SubscriptionItem,
    DownloadItem,
    EpubCatalogItem,
    ContinueItem,
    PodcastFeedItem
  >,
) {
  const critical = fetchers.getContinueItems().then((continueResp) => ({
    continueItems: normalizeItems(continueResp),
  }));

  const sources = Promise.all([
    fetchers.getSubscriptions(),
    fetchers.getDownloads(),
  ]).then(([subscriptionResp, downloadResp]) => ({
    subscriptions: normalizeItems(subscriptionResp),
    downloads: normalizeItems(downloadResp),
  }));

  const epubCatalog = fetchers
    .getEpubCatalog()
    .then((value) => normalizeItems(value))
    .catch(() => [] as EpubCatalogItem[]);

  const podcastFeeds = fetchers
    .getPodcastFeeds()
    .then((value) => normalizePodcastFeeds(value))
    .catch(() => [] as PodcastFeedItem[]);

  return { critical, sources, epubCatalog, podcastFeeds };
}

export function loadDashboardHomeBootstrap<
  ContinueItem,
  SourceSummary,
  PracticeToday,
>(
  fetchers: DashboardHomeBootstrapFetchers<
    ContinueItem,
    SourceSummary,
    PracticeToday
  >,
) {
  const critical = fetchers.getContinueItems().then((continueResp) => ({
    continueItems: normalizeItems(continueResp),
  }));

  const sourceSummary = fetchers.getSourceSummary();
  const practiceToday = fetchers.getPracticeToday();

  return { critical, sourceSummary, practiceToday };
}
