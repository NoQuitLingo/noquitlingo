import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { aiConsentApi, ApiError, type AiConsentRead } from "@lumoralingo/api";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { mobileMMKV } from "../../lib/mmkvStorage";
import { bindAiConsentSync, readAiConsentIntents } from "./offlineAiConsent";
import { useAiConsent } from "./useAiConsent";
import { useAiFeaturePermission } from "./useAiPermissions";

let mockCache: ClientReadCache;
let client: QueryClient;
let stopSync: (() => void) | undefined;
const wrapper = ({ children }: React.PropsWithChildren) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));

jest.mock("@lumoralingo/api", () => ({
  ...jest.requireActual("@lumoralingo/api"),
  aiConsentApi: { read: jest.fn(), update: jest.fn() },
}));
jest.mock("../../components/ui/nativeNotice", () => ({
  showNativeNotice: jest.fn(),
}));
let mockIntentId = 0;
jest.mock("expo-crypto", () => ({
  randomUUID: () => `intent-${++mockIntentId}`,
}));

const scope = createCacheScope("https://consent.test", "owner");
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(aiConsentApi.read).mockReset();
  jest.mocked(aiConsentApi.update).mockReset();
  mobileMMKV.clearAll();
  focusManager.setFocused(true);
  mockCache = new ClientReadCache(createMemoryCacheStorage());
  mockCache.setScope(scope);
  client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });
});
afterEach(() => {
  stopSync?.();
  stopSync = undefined;
  client.clear();
  mockCache.dispose();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});
const option = {
  id: "phrase" as const,
  version: "v1",
  enabled: false,
  title: "Explain a phrase",
  summary: "Sample summary",
  disclosure: "Sample sharing notice",
};

function snapshot(enabled: boolean, version = "v1"): AiConsentRead {
  return {
    choices: [
      {
        feature: "phrase",
        enabled,
        disclosure_version: version,
        recipients: ["Fixture recipient"],
      },
    ],
  };
}

it("keeps a rejected opt-in off, refreshes the disclosure, and uses the saved choice across screen mounts", async () => {
  const read = jest.mocked(aiConsentApi.read);
  const update = jest.mocked(aiConsentApi.update);
  read
    .mockResolvedValueOnce(snapshot(false))
    .mockResolvedValueOnce(snapshot(false, "v2"));
  update.mockRejectedValueOnce(
    new ApiError(409, "Review the new disclosure", undefined, {
      code: "ai.consent.disclosure.changed",
      params: {},
      retryable: false,
    }),
  );
  const onboarding = renderHook(() => useAiConsent(), { wrapper });
  const feature = renderHook(() => useAiFeaturePermission("phrase"), {
    wrapper,
  });
  expect(feature.result.current.allowed).toBe(false);
  await waitFor(() =>
    expect(onboarding.result.current.data).toEqual(snapshot(false)),
  );
  expect(update).not.toHaveBeenCalled();
  await act(async () => onboarding.result.current.save(option, true));
  await waitFor(() =>
    expect(onboarding.result.current.data).toEqual(snapshot(false, "v2")),
  );
  expect(showNativeNotice).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.objectContaining({
        id: "settings:aiConsent.disclosureChanged",
      }),
    }),
  );
  expect(onboarding.result.current.madeChoice).toBe(false);

  update.mockResolvedValueOnce(snapshot(true, "v2"));
  const reviewed = { ...option, version: "v2" };
  await act(async () => onboarding.result.current.save(reviewed, true));
  expect(update).toHaveBeenLastCalledWith(scope, {
    feature: "phrase",
    enabled: true,
    disclosure_version: "v2",
  });
  await waitFor(() => expect(feature.result.current.allowed).toBe(true));
  expect(onboarding.result.current.data).toEqual(snapshot(true, "v2"));
  onboarding.unmount();

  update.mockResolvedValueOnce(snapshot(false, "v2"));
  const settings = renderHook(() => useAiConsent(), { wrapper });
  await waitFor(() =>
    expect(settings.result.current.data).toEqual(snapshot(true, "v2")),
  );
  await act(async () =>
    settings.result.current.save({ ...reviewed, enabled: true }, false),
  );
  expect(update).toHaveBeenLastCalledWith(scope, {
    feature: "phrase",
    enabled: false,
    disclosure_version: "v2",
  });
  await waitFor(() => expect(feature.result.current.allowed).toBe(false));
  expect(settings.result.current.data).toEqual(snapshot(false, "v2"));
  expect(read).toHaveBeenCalledTimes(2);
});

it("cannot restore a revoked grant from a read started before the Settings save", async () => {
  let finishOldRead!: (value: AiConsentRead) => void;
  const read = jest.mocked(aiConsentApi.read);
  read.mockResolvedValueOnce(snapshot(true)).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishOldRead = resolve;
      }),
  );
  jest.mocked(aiConsentApi.update).mockResolvedValueOnce(snapshot(false));
  const settings = renderHook(() => useAiConsent(), { wrapper });
  const feature = renderHook(() => useAiFeaturePermission("phrase"), {
    wrapper,
  });
  await waitFor(() => expect(feature.result.current.allowed).toBe(true));
  act(() => {
    void client.invalidateQueries({ queryKey: ["ai-permissions"] });
  });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await act(async () =>
    settings.result.current.save({ ...option, enabled: true }, false),
  );
  expect(feature.result.current.canUse()).toBe(false);
  await act(async () => finishOldRead(snapshot(true)));
  expect(settings.result.current.data).toEqual(snapshot(false));
  expect(feature.result.current.canUse()).toBe(false);
});

it("keeps an offline Step 3 choice after leaving setup and syncs it without granting early", async () => {
  jest.mocked(aiConsentApi.read).mockResolvedValue(snapshot(false));
  let acknowledge!: (value: AiConsentRead) => void;
  const update = jest.mocked(aiConsentApi.update).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  const setup = renderHook(() => useAiConsent(true, "onboarding"), { wrapper });
  await waitFor(() =>
    expect(setup.result.current.data).toEqual(snapshot(false)),
  );
  act(() => onlineManager.setOnline(false));
  await act(async () => setup.result.current.save(option, true));
  expect(setup.result.current.data).toEqual(snapshot(true));
  expect(update).not.toHaveBeenCalled();
  setup.unmount();
  client.clear();

  const otherScope = createCacheScope("https://consent.test", "other");
  act(() => mockCache.setScope(otherScope));
  const other = renderHook(() => useAiConsent(true, "onboarding"), { wrapper });
  expect(other.result.current.data).toBeNull();
  other.unmount();
  act(() => mockCache.setScope(scope));

  const replay = renderHook(() => useAiConsent(true, "onboarding"), {
    wrapper,
  });
  expect(replay.result.current.data).toEqual(snapshot(true));
  replay.unmount();
  stopSync = bindAiConsentSync(mockCache, client);
  const feature = renderHook(() => useAiFeaturePermission("phrase"), {
    wrapper,
  });
  expect(feature.result.current.canUse()).toBe(false);
  act(() => onlineManager.setOnline(true));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      scope,
      { feature: "phrase", enabled: true, disclosure_version: "v1" },
      expect.anything(),
    ),
  );
  expect(feature.result.current.canUse()).toBe(false);
  jest.mocked(aiConsentApi.read).mockResolvedValue(snapshot(true));
  await act(async () => acknowledge(snapshot(true)));
  await waitFor(() => expect(feature.result.current.allowed).toBe(true));
  expect(readAiConsentIntents(scope)).toEqual([]);
  expect(showNativeNotice).not.toHaveBeenCalled();
});

it("retrieves current details but silently drops an offline choice rejected by the server", async () => {
  const read = jest
    .mocked(aiConsentApi.read)
    .mockResolvedValue(snapshot(false));
  const update = jest
    .mocked(aiConsentApi.update)
    .mockImplementationOnce(async () => {
      read.mockResolvedValue(snapshot(false, "v2"));
      throw new ApiError(409, "Disclosure changed");
    });
  stopSync = bindAiConsentSync(mockCache, client);
  const setup = renderHook(() => useAiConsent(true, "onboarding"), { wrapper });
  await waitFor(() =>
    expect(setup.result.current.data).toEqual(snapshot(false)),
  );
  act(() => onlineManager.setOnline(false));
  await act(async () => setup.result.current.save(option, true));
  expect(setup.result.current.data).toEqual(snapshot(true));

  act(() => onlineManager.setOnline(true));
  await waitFor(() =>
    expect(setup.result.current.data).toEqual(snapshot(false, "v2")),
  );
  expect(update).toHaveBeenCalledTimes(1);
  expect(readAiConsentIntents(scope)).toEqual([]);
  expect(showNativeNotice).not.toHaveBeenCalled();
});

it("retries a backend outage silently without requiring a device reconnect", async () => {
  jest.useFakeTimers();
  try {
    const read = jest
      .mocked(aiConsentApi.read)
      .mockResolvedValue(snapshot(false));
    const update = jest
      .mocked(aiConsentApi.update)
      .mockResolvedValue(snapshot(true));
    stopSync = bindAiConsentSync(mockCache, client);
    const setup = renderHook(() => useAiConsent(true, "onboarding"), {
      wrapper,
    });
    await waitFor(() =>
      expect(setup.result.current.data).toEqual(snapshot(false)),
    );
    read.mockRejectedValueOnce(new ApiError(503, "Server unavailable"));
    await act(async () => setup.result.current.save(option, true));

    expect(update).not.toHaveBeenCalled();
    expect(setup.result.current.data).toEqual(snapshot(true));
    await act(async () => jest.advanceTimersByTimeAsync(30_000));

    await waitFor(() => expect(readAiConsentIntents(scope)).toEqual([]));
    expect(update).toHaveBeenCalledTimes(1);
    expect(showNativeNotice).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

it("does not create a choice for an account with no previously loaded disclosure", async () => {
  onlineManager.setOnline(false);
  const setup = renderHook(() => useAiConsent(true, "onboarding"), { wrapper });
  await act(async () => setup.result.current.save(option, true));
  expect(setup.result.current.data).toBeNull();
  expect(readAiConsentIntents(scope)).toEqual([]);
});

it("does not grant a feature the learner withdrew before the phone reconnected", async () => {
  jest.mocked(aiConsentApi.read).mockResolvedValue(snapshot(false));
  stopSync = bindAiConsentSync(mockCache, client);
  const setup = renderHook(() => useAiConsent(true, "onboarding"), { wrapper });
  await waitFor(() =>
    expect(setup.result.current.data).toEqual(snapshot(false)),
  );
  act(() => onlineManager.setOnline(false));
  await act(async () => setup.result.current.save(option, true));
  await act(async () =>
    setup.result.current.save({ ...option, enabled: true }, false),
  );

  act(() => onlineManager.setOnline(true));
  await waitFor(() => expect(readAiConsentIntents(scope)).toEqual([]));
  expect(setup.result.current.data).toEqual(snapshot(false));
  expect(aiConsentApi.update).not.toHaveBeenCalled();
});

it("withdraws an otherwise enabled control when the device goes offline", async () => {
  jest.mocked(aiConsentApi.read).mockResolvedValue(snapshot(true));
  const feature = renderHook(() => useAiFeaturePermission("phrase"), {
    wrapper,
  });
  await waitFor(() => expect(feature.result.current.allowed).toBe(true));
  const oldCheck = feature.result.current.canUse;
  act(() => {
    onlineManager.setOnline(false);
    expect(oldCheck()).toBe(false);
  });
  expect(feature.result.current.allowed).toBe(false);
});

it("withdraws a grant synchronously on account retirement, even on A → B → A", async () => {
  jest
    .mocked(aiConsentApi.read)
    .mockResolvedValueOnce(snapshot(true))
    .mockResolvedValue(snapshot(false));
  const feature = renderHook(() => useAiFeaturePermission("phrase"), {
    wrapper,
  });
  await waitFor(() => expect(feature.result.current.allowed).toBe(true));
  const oldCheck = feature.result.current.canUse;
  act(() => {
    mockCache.setScope(
      createCacheScope("https://consent.test", "another-account"),
    );
    mockCache.setScope(scope);
    expect(oldCheck()).toBe(false);
  });
  expect(feature.result.current.allowed).toBe(false);
  await waitFor(() => expect(aiConsentApi.read).toHaveBeenCalledTimes(2));
  expect(oldCheck()).toBe(false);
});
