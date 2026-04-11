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
  SubscriptionItem,
  DownloadItem,
  EpubCatalogItem,
  ContinueItem,
> {
  subscriptions: SubscriptionItem[];
  downloads: DownloadItem[];
  catalogItems: EpubCatalogItem[];
  continueItems: ContinueItem[];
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
  const critical = Promise.all([
    fetchers.getSubscriptions(),
    fetchers.getDownloads(),
    fetchers.getEpubCatalog(),
    fetchers.getContinueItems(),
  ]).then(([subscriptionResp, downloadResp, catalogResp, continueResp]) => ({
    subscriptions: normalizeItems(subscriptionResp),
    downloads: normalizeItems(downloadResp),
    catalogItems: normalizeItems(catalogResp),
    continueItems: normalizeItems(continueResp),
  }));

  const podcastFeeds = fetchers
    .getPodcastFeeds()
    .then((value) => normalizePodcastFeeds(value))
    .catch(() => [] as PodcastFeedItem[]);

  return { critical, podcastFeeds };
}
