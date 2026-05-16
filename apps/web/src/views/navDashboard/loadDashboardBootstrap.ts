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
  PracticeToday,
> {
  getContinueItems: () => Promise<ItemsResponse<ContinueItem>>;
  getSourceSummary: () => Promise<SourceSummary>;
  getPracticeToday: () => Promise<PracticeToday>;
}

const normalizeItems = <T>(value: ItemsResponse<T> | undefined): T[] =>
  Array.isArray(value?.items) ? value.items : [];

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
