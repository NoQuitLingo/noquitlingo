interface ItemsResponse<T> {
  items?: T[];
}

export interface DashboardCriticalData<
  ContinueItem,
> {
  continueItems: ContinueItem[];
}

export interface DashboardHomeBootstrapFetchers<
  ContinueItem,
  SourceSummary,
> {
  getContinueItems: () => Promise<ItemsResponse<ContinueItem>>;
  getSourceSummary: () => Promise<SourceSummary>;
}

const normalizeItems = <T>(value: ItemsResponse<T> | undefined): T[] =>
  Array.isArray(value?.items) ? value.items : [];

export function loadDashboardHomeBootstrap<
  ContinueItem,
  SourceSummary,
>(
  fetchers: DashboardHomeBootstrapFetchers<
    ContinueItem,
    SourceSummary
  >,
) {
  const critical = fetchers.getContinueItems().then((continueResp) => ({
    continueItems: normalizeItems(continueResp),
  }));

  const sourceSummary = fetchers.getSourceSummary();

  return { critical, sourceSummary };
}
