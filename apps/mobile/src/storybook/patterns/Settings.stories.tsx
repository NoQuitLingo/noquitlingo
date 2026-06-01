import {
  SettingsAccountsSurface,
  SettingsBackendSurface,
  SettingsGeneralSurface,
  SettingsPlaybackCacheSurface,
  SettingsWordbooksSurface,
} from "../../features/settings/SettingsStorySurfaces";

const meta = {
  title: "Patterns/Mobile/Settings",
};

export default meta;

export const GeneralTogglesAndRows = {
  render: () => <SettingsGeneralSurface />,
};

export const AccountList = {
  render: () => (
    <SettingsAccountsSurface
      accounts={[
        { id: "1", email: "admin@test.com", backendBaseUrl: "https://api.lumoralingo.local", active: true },
        { id: "2", email: "learner@example.com", backendBaseUrl: "https://staging.lumoralingo.local" },
        { id: "3", email: "archived@example.com", backendBaseUrl: "https://old.lumoralingo.local", removing: true },
      ]}
    />
  ),
};

export const BackendOverridePanel = {
  render: () => <SettingsBackendSurface enabled backendBaseUrl="https://mobile-lab.lumoralingo.local" />,
};

export const PlaybackCacheAvailable = {
  render: () => <SettingsPlaybackCacheSurface cacheInfo={{ available: true, sizeBytes: 78 * 1024 * 1024, maxSizeBytes: 256 * 1024 * 1024, message: "Playback cache cleared. Podcast downloads were not changed." }} />,
};

export const PlaybackCacheUnavailable = {
  render: () => <SettingsPlaybackCacheSurface cacheInfo={{ available: false, sizeBytes: 0, maxSizeBytes: 0, message: "Media3 playback cache is unavailable in this runtime." }} />,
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
