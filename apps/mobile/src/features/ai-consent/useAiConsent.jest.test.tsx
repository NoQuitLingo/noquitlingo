import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import {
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
import { useAiConsent } from "./useAiConsent";
import { useAiFeaturePermission } from "./useAiPermissions";

let mockCache: ClientReadCache;
let client: QueryClient;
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

const scope = createCacheScope("https://consent.test", "owner");
beforeEach(() => {
  jest.clearAllMocks();
  mockCache = new ClientReadCache(createMemoryCacheStorage());
  mockCache.setScope(scope);
  client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });
});
afterEach(() => {
  client.clear();
  mockCache.dispose();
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
