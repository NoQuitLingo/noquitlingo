import type { DictionarySourceSummary } from "@lumoralingo/api";

import {
  SettingsAccountsSurface,
  SettingsServerConnectionSurface,
  SettingsGeneralSurface,
  SettingsPlaybackCacheSurface,
  SettingsWordbooksSurface,
} from "../../features/settings/SettingsStorySurfaces";
import { DictionarySourceSettingsSection } from "../../features/settings/DictionarySourceSettingsSection";

const meta = {
  title: "Patterns/Mobile/Settings",
};

export default meta;

const dictionarySources = [
  {
    source_id: "ldoce5",
    display_name: "Longman Dictionary of Contemporary English",
    kind: "lexical",
    status: "ready",
    capabilities: ["entry", "examples", "audio"],
    entry_count: 124000,
  },
  {
    source_id: "collins",
    display_name: "Collins COBUILD",
    kind: "lexical",
    status: "ready",
    capabilities: ["entry", "examples"],
    entry_count: 82000,
  },
  {
    source_id: "wordnet",
    display_name: "WordNet",
    kind: "thesaurus",
    status: "ready",
    capabilities: ["entry"],
    entry_count: 155000,
  },
  {
    source_id: "local_custom",
    display_name: "Imported Custom Dictionary",
    kind: "custom",
    status: "missing",
    capabilities: [],
    entry_count: 0,
    message: "Resource folder not found.",
  },
] as unknown as DictionarySourceSummary[];

const noopAsync = async () => {};

export const GeneralTogglesAndRows = {
  render: () => <SettingsGeneralSurface />,
};

export const AccountList = {
  render: () => (
    <SettingsAccountsSurface
      accounts={[
        {
          id: "1",
          email: "admin@test.com",
          backendBaseUrl: "https://api.lumoralingo.local",
          active: true,
        },
        {
          id: "2",
          email: "learner@example.com",
          backendBaseUrl: "https://staging.lumoralingo.local",
        },
        {
          id: "3",
          email: "archived@example.com",
          backendBaseUrl: "https://old.lumoralingo.local",
          removing: true,
        },
      ]}
    />
  ),
};

export const ServerConnectionPanel = {
  render: () => (
    <SettingsServerConnectionSurface
      enabled
      backendBaseUrl="https://mobile-lab.lumoralingo.local"
    />
  ),
};

export const PlaybackCacheAvailable = {
  render: () => (
    <SettingsPlaybackCacheSurface
      cacheInfo={{
        available: true,
        sizeBytes: 78 * 1024 * 1024,
        maxSizeBytes: 256 * 1024 * 1024,
        message: "Playback cache cleared. Podcast downloads were not changed.",
      }}
    />
  ),
};

export const PlaybackCacheUnavailable = {
  render: () => (
    <SettingsPlaybackCacheSurface
      cacheInfo={{
        available: false,
        sizeBytes: 0,
        maxSizeBytes: 0,
        message: "Playback cache controls aren't available on this device.",
      }}
    />
  ),
};

export const WordbookRows = {
  render: () => (
    <SettingsWordbooksSurface
      wordbooks={[
        { id: 1, name: "Academic Phrases", wordCount: 128, active: true },
        { id: 2, name: "Business English", wordCount: 92 },
        { id: 3, name: "Podcast Vocabulary", wordCount: 47, active: true },
      ]}
      activeWordCount={175}
    />
  ),
};

export const DictionarySourcesReady = {
  render: () => (
    <DictionarySourceSettingsSection
      dictionaryMessage="4 dictionary sources discovered. 3 are ready for entry lookup."
      dictionarySources={dictionarySources}
      enabledDictionarySourceIds={["ldoce5", "collins"]}
      onSetEnabledDictionarySourceIds={noopAsync}
    />
  ),
};

export const DictionarySourcesSingleReady = {
  render: () => (
    <DictionarySourceSettingsSection
      dictionaryMessage="Only one ready entry dictionary is available, so it stays enabled."
      dictionarySources={dictionarySources.slice(0, 1)}
      enabledDictionarySourceIds={["ldoce5"]}
      onSetEnabledDictionarySourceIds={noopAsync}
    />
  ),
};

export const DictionarySourcesEmptyRegistry = {
  render: () => (
    <DictionarySourceSettingsSection
      dictionaryMessage="Dictionary sources aren't available on this device."
      dictionarySources={[]}
      enabledDictionarySourceIds={[]}
      onSetEnabledDictionarySourceIds={noopAsync}
    />
  ),
};
