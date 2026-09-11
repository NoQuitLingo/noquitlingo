import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  ClientCacheSettingsPanelView,
  type ClientCacheSettingsViewData,
} from "../../views/settings/ClientCacheSettingsPanel";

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
];

const ready: ClientCacheSettingsViewData = {
  rows,
  status: "ready",
  busy: null,
  feedback: null,
  metrics: {
    hits: 182,
    misses: 23,
    refreshes: 41,
    failures: 2,
    averageReadMs: 18.6,
  },
};

const meta = {
  title: "Patterns/Web/Client Cache Settings",
  component: ClientCacheSettingsPanelView,
  parameters: { layout: "padded" },
  args: {
    data: ready,
    confirmation: null,
    advanced: false,
    onRefresh: noop,
    onClear: noop,
    onToggleAdvanced: noop,
    onCancelConfirmation: noop,
    onConfirm: noop,
  },
} satisfies Meta<typeof ClientCacheSettingsPanelView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = {
  args: {
    data: { ...ready, rows: [], status: "loading" },
  },
};

export const RefreshingWithSavedUsage: Story = {
  args: {
    data: { ...ready, status: "loading" },
  },
};

export const ReadyLight: Story = {
  parameters: { theme: "light" },
};

export const ReadyDark: Story = {
  parameters: { theme: "dark" },
};

export const AdvancedDiagnostics: Story = {
  args: { advanced: true },
};

export const UsageUnavailable: Story = {
  args: {
    data: {
      ...ready,
      status: "unavailable",
      rows: rows.map((row, index) =>
        index === 1 ? { ...row, usage: null } : row,
      ),
    },
  },
};

export const ConfirmClearAll: Story = {
  args: {
    confirmation: "all",
    data: { ...ready, busy: "all" },
  },
};

export const Clearing: Story = {
  args: { data: { ...ready, busy: "dictionary" } },
};

export const ClearSucceeded: Story = {
  args: { data: { ...ready, feedback: "cleared" } },
};

export const ClearFailed: Story = {
  args: { data: { ...ready, feedback: "failed" } },
};
