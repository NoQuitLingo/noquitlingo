import React from "react";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react-native";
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
} from "@noquitlingo/shared/client-cache";
import { aiConsentApi, ApiError, type AiConsentRead } from "@noquitlingo/api";
import { confirmNativeDialog } from "../../components/ui/nativeDialog";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import {
  initializeMobileI18n,
  resetMobileI18nForTests,
} from "../../i18n/mobileI18n";
import { mobileMMKV } from "../../lib/mmkvStorage";
import { bindAiConsentSync, readAiConsentIntents } from "./offlineAiConsent";
import { AiConsentScreen } from "./AiConsentScreen";
import { useAiConsent } from "./useAiConsent";
import { useAiFeaturePermission, mobilePolicy } from "./useAiPermissions";

let mockCache: ClientReadCache;
let client: QueryClient;
let stopSync: (() => void) | undefined;
const wrapper = ({ children }: React.PropsWithChildren) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));

jest.mock("@noquitlingo/api", () => ({
  ...jest.requireActual("@noquitlingo/api"),
  aiConsentApi: { read: jest.fn(), update: jest.fn() },
}));
jest.mock("../../components/ui/nativeNotice", () => ({
  showNativeNotice: jest.fn(),
}));
jest.mock("../../components/ui/nativeDialog", () => ({
  confirmNativeDialog: jest.fn(),
}));
const prompt = jest.mocked(confirmNativeDialog);
let mockIntentId = 0;
jest.mock("expo-crypto", () => ({
  randomUUID: () => `intent-${++mockIntentId}`,
}));

beforeAll(async () => {
  await initializeMobileI18n({
    preferredLanguages: ["en-US"],
    storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    layoutDirectionManager: {
      isRTL: false,
      allowRTL: () => {},
      forceRTL: () => {},
    },
  });
});
afterAll(() => resetMobileI18nForTests());
const scope = createCacheScope("https://consent.test", "owner");
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(aiConsentApi.read).mockReset();
  jest.mocked(aiConsentApi.update).mockReset();
  mobileMMKV.clearAll();
  prompt.mockReset().mockResolvedValue(true);
  focusManager.setFocused(true);
  mockCache = new ClientReadCache(createMemoryCacheStorage());
  mockCache.setScope(scope);
  client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });
  stopSync = bindAiConsentSync(mockCache, client);
});
afterEach(() => {
  stopSync?.();
  stopSync = undefined;
  client.clear();
  mockCache.dispose();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});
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

it("marks only changed permissions and clears the label and accessible name on approval", async () => {
  const phrase = snapshot(false).choices[0];
  const others: AiConsentRead["choices"] = [
    { ...phrase, feature: "library" },
    { ...phrase, feature: "clip", attention: "withdrawn" },
    { ...phrase, feature: "dictation", enabled: true },
  ];
  jest.mocked(aiConsentApi.read).mockResolvedValue({
    choices: [{ ...phrase, attention: "review" }, ...others],
  });
  jest.mocked(aiConsentApi.update).mockResolvedValue({
    choices: [{ ...phrase, enabled: true }, ...others],
  });
  await render(<AiConsentScreen back={jest.fn()} />, { wrapper });

  expect(await screen.findByText("Updated")).toBeVisible();
  expect(
    screen.getByRole("button", { name: /Explain a phrase.*Updated/ }),
  ).toBeVisible();
  await fireEvent.press(
    screen.getByRole("switch", { name: "Explain a phrase" }),
  );
  expect(
    await screen.findByRole("switch", {
      name: "Explain a phrase",
      checked: true,
    }),
  ).toBeVisible();
  expect(screen.queryByText("Updated")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Explain a phrase. What’s shared" }),
  ).toBeVisible();
});

it("confirms a Settings enable with the recipient and privacy details", async () => {
  await mobilePolicy.prompt({
    kind: "settings",
    choice: snapshot(false).choices[0],
    signal: new AbortController().signal,
  });
  expect(prompt).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining("Fixture recipient"),
      scrollableDetails: expect.objectContaining({
        actionLabel: "Privacy details",
      }),
    }),
  );
});

it("revalidates the disclosure on a rejected Settings enable and asks again", async () => {
  jest
    .mocked(aiConsentApi.read)
    .mockResolvedValueOnce(snapshot(false))
    .mockResolvedValue(snapshot(false, "v2"));
  const update = jest
    .mocked(aiConsentApi.update)
    .mockRejectedValueOnce(
      new ApiError(409, "Review the new disclosure", undefined, {
        code: "ai.consent.disclosure.changed",
        params: {},
        retryable: false,
      }),
    )
    .mockResolvedValue(snapshot(true, "v2"));
  const { result } = renderHook(() => useAiConsent(), { wrapper });
  await waitFor(() => expect(result.current.data).toEqual(snapshot(false)));
  const allow = () =>
    result.current.save(result.current.data!.choices[0], true);
  await act(async () => {
    expect(await allow()).toBe(false);
  });
  expect(showNativeNotice).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.objectContaining({
        id: "settings:aiConsent.disclosureChanged",
      }),
    }),
  );
  await waitFor(() =>
    expect(result.current.data).toEqual(snapshot(false, "v2")),
  );
  await act(async () => {
    expect(await allow()).toBe(true);
  });
  expect(prompt).toHaveBeenCalledTimes(2);
  expect(update).toHaveBeenLastCalledWith(scope, {
    feature: "phrase",
    enabled: true,
    disclosure_version: "v2",
  });
  await waitFor(() =>
    expect(result.current.data).toEqual(snapshot(true, "v2")),
  );
});

it("keeps automatic checks silent, respects Not now, then resumes only after an explicit retry succeeds", async () => {
  jest.mocked(aiConsentApi.read).mockResolvedValue(snapshot(false));
  const update = jest
    .mocked(aiConsentApi.update)
    .mockRejectedValueOnce(new ApiError(503, "unavailable"))
    .mockResolvedValue(snapshot(true));
  const { result } = renderHook(() => useAiFeaturePermission("phrase"), {
    wrapper,
  });
  expect(await result.current.confirm()).toBe(false);
  expect(prompt).not.toHaveBeenCalled();
  prompt.mockResolvedValueOnce(false);
  await act(async () => {
    expect(await result.current.request()).toBe(false);
  });
  expect(update).not.toHaveBeenCalled();
  await act(async () => {
    expect(await result.current.request()).toBe(true);
  });
  expect(prompt).toHaveBeenLastCalledWith(
    expect.objectContaining({ confirmLabel: "Try again" }),
  );
  expect(update).toHaveBeenCalledTimes(2);
  expect(result.current.canUse()).toBe(true);
});

it("does not accept a pending approval from a retired account", async () => {
  jest.mocked(aiConsentApi.read).mockResolvedValue(snapshot(false));
  let accept!: (value: boolean) => void;
  prompt.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        accept = resolve;
      }),
  );
  const { result } = renderHook(() => useAiFeaturePermission("phrase"), {
    wrapper,
  });
  const request = result.current.request();
  await waitFor(() => expect(prompt).toHaveBeenCalled());
  act(() => mockCache.setScope(null));
  accept(true);
  expect(await request).toBe(false);
  expect(aiConsentApi.update).not.toHaveBeenCalled();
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
  await act(async () => {
    await settings.result.current.save(snapshot(true).choices[0], false);
  });
  expect(feature.result.current.canUse()).toBe(false);
  await waitFor(() => expect(aiConsentApi.update).toHaveBeenCalled());
  await act(async () => finishOldRead(snapshot(true)));
  expect(settings.result.current.data).toEqual(snapshot(false));
  expect(feature.result.current.canUse()).toBe(false);
});

it("a late Settings enable cannot discard a newer withdrawal", async () => {
  jest.mocked(aiConsentApi.read).mockResolvedValue(snapshot(false));
  let complete!: (data: AiConsentRead) => void;
  const update = jest
    .mocked(aiConsentApi.update)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    )
    .mockResolvedValue(snapshot(false));
  const first = renderHook(() => useAiConsent(), { wrapper });
  await waitFor(() =>
    expect(first.result.current.data).toEqual(snapshot(false)),
  );
  let saving!: Promise<boolean>;
  act(() => {
    saving = first.result.current.save(snapshot(false).choices[0], true);
  });
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  first.unmount();
  const next = renderHook(() => useAiConsent(), { wrapper });
  await act(async () => {
    await next.result.current.save(snapshot(true).choices[0], false);
    complete(snapshot(true));
    await saving;
  });
  await waitFor(() =>
    expect(update).toHaveBeenLastCalledWith(
      scope,
      expect.objectContaining({ enabled: false }),
      expect.anything(),
    ),
  );
  expect(next.result.current.data?.choices[0].enabled).toBe(false);
});

it("blocks immediately while offline, survives unmount, and syncs only withdrawals after reconnect", async () => {
  jest.mocked(aiConsentApi.read).mockResolvedValue(snapshot(true));
  const update = jest
    .mocked(aiConsentApi.update)
    .mockResolvedValue(snapshot(false));
  const settings = renderHook(() => useAiConsent(), { wrapper });
  const feature = renderHook(() => useAiFeaturePermission("phrase"), {
    wrapper,
  });
  await waitFor(() => expect(feature.result.current.allowed).toBe(true));
  act(() => onlineManager.setOnline(false));
  await act(async () => {
    await settings.result.current.save(snapshot(true).choices[0], false);
  });
  expect(settings.result.current.data?.choices[0]).toMatchObject({
    enabled: false,
    attention: "withdrawn",
  });
  expect(prompt).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  expect(readAiConsentIntents(scope)).toHaveLength(1);
  settings.unmount();
  jest.mocked(aiConsentApi.read).mockResolvedValue(snapshot(false));
  act(() => {
    onlineManager.setOnline(true);
    expect(feature.result.current.canUse()).toBe(false);
  });
  await waitFor(() => expect(readAiConsentIntents(scope)).toEqual([]));
  expect(update).toHaveBeenCalledWith(
    scope,
    expect.objectContaining({ enabled: false, feature: "phrase" }),
    expect.anything(),
  );
  expect(feature.result.current.canUse()).toBe(false);
});

it("never replays a queued opt-in from an older onboarding build", async () => {
  const key = `ai-consent-pending:v1::${encodeURIComponent(scope)}`;
  mobileMMKV.set(
    key,
    JSON.stringify([
      { id: "old", feature: "phrase", enabled: true, disclosure_version: "v1" },
    ]),
  );
  expect(readAiConsentIntents(scope)).toEqual([]);
  expect(aiConsentApi.update).not.toHaveBeenCalled();
});

it("retries an unsynchronized withdrawal without requiring a device reconnect", async () => {
  jest.useFakeTimers();
  try {
    jest.mocked(aiConsentApi.read).mockResolvedValue(snapshot(true));
    const update = jest
      .mocked(aiConsentApi.update)
      .mockRejectedValueOnce(new ApiError(503, "offline"))
      .mockResolvedValue(snapshot(false));
    const { result } = renderHook(() => useAiConsent(), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual(snapshot(true)));
    await act(async () => {
      await result.current.save(snapshot(true).choices[0], false);
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(result.current.data?.choices[0].enabled).toBe(false);
    await act(async () => jest.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(readAiConsentIntents(scope)).toEqual([]));
    expect(update).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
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
