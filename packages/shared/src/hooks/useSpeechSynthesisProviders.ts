import { authService, type SpeechSynthesisProviderId } from "@lumoralingo/api";
import {
  getClientCapabilitiesSnapshot,
  refreshClientCapabilities,
  useClientCapabilities,
} from "../client-policy/runtime";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import {
  isLookupPronunciationServerProvider,
  type LookupPronunciationServerProvider,
} from "../preferences/syncedPreferences";
import { useCacheAdmission } from "./useCacheAdmission";

interface Options {
  cache: ClientReadCache;
  enabled: boolean;
  savedProvider: LookupPronunciationServerProvider;
}

const isProviderId = (value: unknown): value is SpeechSynthesisProviderId =>
  value !== "default" && isLookupPronunciationServerProvider(value);

/** Resolve the server default for display, never as a write to synced settings. */
export function useSpeechSynthesisProviders({
  cache,
  enabled,
  savedProvider,
}: Options) {
  const admission = useCacheAdmission(cache);
  const capabilities = useClientCapabilities(
    enabled &&
      !!admission.scope &&
      admission.scope === authService.getSessionScope(),
  );
  const feature = capabilities?.features.speech_synthesis;
  const data = feature?.state === "available" ? feature : null;
  const invalid =
    data &&
    (!Array.isArray(data.providers) ||
      !data.providers.every(isProviderId) ||
      (data.default_provider !== null && !isProviderId(data.default_provider)));
  const providers = data && !invalid ? [...new Set(data.providers)] : [];
  const requested =
    savedProvider === "default" ? data?.default_provider : savedProvider;
  const selectedProvider =
    requested && providers.includes(requested) ? requested : null;
  const status = !enabled
    ? "idle"
    : capabilities === undefined
      ? "loading"
      : !capabilities || invalid
        ? "error"
        : "ready";
  const current = authService.captureRuntimeGuard();
  const isSelectable = (value: unknown): value is SpeechSynthesisProviderId =>
    current() &&
    cache.getAdmission() === admission &&
    getClientCapabilitiesSnapshot() === capabilities &&
    providers.some((provider) => provider === value);

  return {
    status,
    providers,
    selectedProvider,
    unavailableSelection: Boolean(providers.length && !selectedProvider),
    isSelectable,
    retry: () => {
      if (current() && cache.getAdmission() === admission)
        void refreshClientCapabilities();
    },
  };
}
