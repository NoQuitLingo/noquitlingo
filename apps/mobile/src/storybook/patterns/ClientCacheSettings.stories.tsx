import {
  ClientCacheSettingsPanelView,
  type ClientCacheSettingsViewData,
} from "../../features/settings/ClientCacheSettingsPanel";

const noop = () => {};

const rows: ClientCacheSettingsViewData["rows"] = [
  {
    category: "navigation",
    usage: { entries: 18, bytes: 3.4 * 1024 * 1024 },
    maxBytes: 8 * 1024 * 1024,
  },
  {
    category: "dictionary",
    usage: { entries: 74, bytes: 6.8 * 1024 * 1024 },
    maxBytes: 16 * 1024 * 1024,
  },
  {
    category: "cover-images",
    usage: { entries: 126, bytes: 38.2 * 1024 * 1024 },
    maxBytes: 128 * 1024 * 1024,
  },
  {
    category: "page-images",
    usage: { entries: 24, bytes: 92.5 * 1024 * 1024 },
    maxBytes: 256 * 1024 * 1024,
  },
];

const ready: ClientCacheSettingsViewData = {
  rows,
  totalUsedBytes: 140.9 * 1024 * 1024,
  totalLimitBytes: 576 * 1024 * 1024,
  status: "ready",
  busy: null,
  feedback: null,
};

const meta = {
  title: "Patterns/Mobile/Client Cache Settings",
};

export default meta;

const view = (data: ClientCacheSettingsViewData) => (
  <ClientCacheSettingsPanelView data={data} onRefresh={noop} onClear={noop} />
);

export const Loading = {
  render: () =>
    view({ ...ready, rows: [], totalUsedBytes: null, status: "loading" }),
  parameters: { theme: "light" },
};

export const RefreshingWithSavedUsage = {
  render: () => view({ ...ready, status: "loading" }),
  parameters: { theme: "light" },
};

export const ReadyLight = {
  render: () => view(ready),
  parameters: { theme: "light" },
};

export const ReadyDark = {
  render: () => view(ready),
  parameters: { theme: "dark" },
};

export const UsageUnavailable = {
  render: () =>
    view({
      ...ready,
      status: "unavailable",
      totalUsedBytes: null,
      rows: rows.map((row, index) =>
        index === 1 ? { ...row, usage: null } : row,
      ),
    }),
  parameters: { theme: "light" },
};

export const Clearing = {
  render: () => view({ ...ready, busy: "all" }),
  parameters: { theme: "light" },
};

export const ClearSucceeded = {
  render: () => view({ ...ready, feedback: "cleared" }),
  parameters: { theme: "light" },
};

export const ClearFailed = {
  render: () => view({ ...ready, feedback: "failed" }),
  parameters: { theme: "light" },
};

export const LoadingDark = {
  ...Loading,
  parameters: { theme: "dark" },
};

export const RefreshingWithSavedUsageDark = {
  ...RefreshingWithSavedUsage,
  parameters: { theme: "dark" },
};

export const UsageUnavailableDark = {
  ...UsageUnavailable,
  parameters: { theme: "dark" },
};

export const ClearingDark = {
  ...Clearing,
  parameters: { theme: "dark" },
};

export const ClearSucceededDark = {
  ...ClearSucceeded,
  parameters: { theme: "dark" },
};

export const ClearFailedDark = {
  ...ClearFailed,
  parameters: { theme: "dark" },
};
