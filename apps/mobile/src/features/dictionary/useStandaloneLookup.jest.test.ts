import { dictionaryApi } from "@noquitlingo/api";
import { onlineManager } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import {
  createMobileStandaloneLookup,
  useStandaloneLookup,
} from "./useStandaloneLookup";
import { streamStandaloneExplanation } from "./streamStandaloneExplanation";

let mockLocalEpoch = 0;
let mockRemoteEpoch = 0;
const mockAuth: {
  isInitialized: boolean;
  remoteAdmission: (() => boolean) | null;
} = {
  isInitialized: true,
  remoteAdmission: null,
};
jest.mock("@noquitlingo/store", () => ({
  useAuthStore: { getState: () => mockAuth, subscribe: () => () => {} },
  useSettingsStore: {
    getState: () => ({
      explanationLocale: "en-US",
      enabledDictionarySourceIds: ["free_dictionary"],
      enabledDictionarySourceSelectionExplicit: true,
    }),
  },
}));
jest.mock("../../../modules/local-dictionaries", () => ({
  isLocalDictionaryAvailable: () => false,
  localDictionaryPort: {},
}));
jest.mock("../ai-consent/useAiPermissions", () => ({
  useAiFeaturePermission: () => ({ allowed: false, canUse: () => false }),
}));
jest.mock("./streamStandaloneExplanation", () => ({
  streamStandaloneExplanation: jest
    .fn()
    .mockResolvedValue({ stage: "brief", explanation: "A greeting." }),
}));
jest.mock("@noquitlingo/api", () => ({
  ...jest.requireActual("@noquitlingo/api"),
  authService: {
    getSessionScope: () => "https://backend.test/account-a",
    captureLocalAdmissionGuard: () => {
      const epoch = mockLocalEpoch;
      return () => epoch === mockLocalEpoch;
    },
    captureRuntimeGuard: () => {
      const epoch = mockRemoteEpoch;
      return () => epoch === mockRemoteEpoch;
    },
  },
  dictionaryApi: {
    listSources: jest.fn(),
    lookupSource: jest.fn(),
    lookupSources: jest.fn(),
  },
}));
it("keeps search through an iOS permission sheet but clears it on backgrounding", () => {
  const listeners = new Set<(state: AppStateStatus) => void>();
  const appState = jest
    .spyOn(AppState, "addEventListener")
    .mockImplementation((_event, listener) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    });
  const { result, unmount } = renderHook(() => useStandaloneLookup());
  try {
    act(() => result.current.session.submit("hello"));
    act(() => listeners.forEach((listener) => listener("inactive")));
    expect(result.current.state.text).toBe("hello");
    act(() => listeners.forEach((listener) => listener("background")));
    expect(result.current.state.text).toBe("");
  } finally {
    unmount();
    appState.mockRestore();
  }
});

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
beforeEach(() => {
  jest.clearAllMocks();
  mockLocalEpoch = 0;
  mockRemoteEpoch = 0;
  mockAuth.isInitialized = true;
  mockAuth.remoteAdmission = null;
  onlineManager.setOnline(true);
});

it("does not discover remote sources or explain an expression without admission, even without a native dictionary port", async () => {
  mockAuth.remoteAdmission = () => false;
  const session = createMobileStandaloneLookup();
  session.submit("the complete expression");
  await flush();
  expect(session.getSnapshot()).toMatchObject({
    text: "the complete expression",
    mode: "dictionary",
    access: "guest",
  });
  expect(dictionaryApi.listSources).not.toHaveBeenCalled();
  expect(dictionaryApi.lookupSources).not.toHaveBeenCalled();
  expect(streamStandaloneExplanation).not.toHaveBeenCalled();
  session.dispose();
});

it("keeps online dictionaries available when phrase explanations are Off", async () => {
  mockAuth.remoteAdmission = () => true;
  const session = createMobileStandaloneLookup();
  session.submit("the complete expression");
  await flush();
  expect(session.getSnapshot()).toMatchObject({
    mode: "dictionary",
    access: "online",
    brief: null,
  });
  expect(dictionaryApi.listSources).toHaveBeenCalled();
  expect(streamStandaloneExplanation).not.toHaveBeenCalled();
  session.dispose();
});

it("keeps bootstrap device lookup independent, never replays it online, and clears on a later identity change", async () => {
  mockAuth.isInitialized = false;
  const session = createMobileStandaloneLookup(undefined, () => true);
  session.submit("hello");
  await flush();
  mockLocalEpoch++;
  mockRemoteEpoch++;
  mockAuth.isInitialized = true;
  mockAuth.remoteAdmission = () => true;
  session.accessChanged();
  expect(session.getSnapshot()).toMatchObject({
    text: "hello",
    access: "online",
  });
  expect(dictionaryApi.listSources).not.toHaveBeenCalled();
  expect(dictionaryApi.lookupSources).not.toHaveBeenCalled();
  expect(streamStandaloneExplanation).not.toHaveBeenCalled();
  session.submit("the complete expression");
  await flush();
  expect(streamStandaloneExplanation).toHaveBeenCalledWith(
    {
      text: "the complete expression",
      stage: "brief",
      learning_language: "en",
      explanation_locale: "en-US",
    },
    expect.any(AbortSignal),
    expect.any(Function),
    expect.any(Function),
  );
  expect(session.getSnapshot().brief).toBe("A greeting.");
  const isCurrent = jest.mocked(streamStandaloneExplanation).mock.calls[0][2];
  expect(isCurrent?.()).toBe(true);
  mockLocalEpoch++;
  mockRemoteEpoch++;
  expect(isCurrent?.()).toBe(false);
  session.accessChanged();
  expect(session.getSnapshot()).toMatchObject({
    text: "",
    brief: null,
    detail: null,
  });
  session.dispose();
});

it("preserves a failed source as an error and forwards live admission to the single-source read", async () => {
  let admitted = true;
  mockAuth.remoteAdmission = () => admitted;
  jest.mocked(dictionaryApi.listSources).mockResolvedValue({
    items: [
      {
        source_id: "free_dictionary",
        display_name: "Dictionary",
        kind: "free",
        format: "sqlite",
        capabilities: ["entry"],
        status: "ready",
        artifact_version: 1,
      },
    ],
  });
  jest
    .mocked(dictionaryApi.lookupSource)
    .mockRejectedValue(new Error("controlled unavailable source"));
  const session = createMobileStandaloneLookup();
  session.submit("hello");
  await flush();
  expect(dictionaryApi.lookupSource).toHaveBeenCalledWith(
    "free_dictionary",
    "hello",
    expect.objectContaining({
      cache: "no-store",
      learningLanguage: "en",
      signal: expect.any(AbortSignal),
      isCurrent: expect.any(Function),
    }),
  );
  expect(dictionaryApi.lookupSources).not.toHaveBeenCalled();
  expect(session.getSnapshot().dictionary).toMatchObject({
    pending: false,
    data: { sources: [{ sourceId: "free_dictionary", status: "error" }] },
  });
  const catalogCurrent = jest.mocked(dictionaryApi.listSources).mock.calls[0][0]
    ?.isCurrent;
  const lookupCurrent = jest.mocked(dictionaryApi.lookupSource).mock.calls[0][2]
    ?.isCurrent;
  expect(catalogCurrent?.()).toBe(true);
  expect(lookupCurrent?.()).toBe(true);
  admitted = false;
  expect(catalogCurrent?.()).toBe(false);
  expect(lookupCurrent?.()).toBe(false);
  session.dispose();
});

it("retires the native source guard before JS auth/app-state notifications can arrive", async () => {
  mockAuth.remoteAdmission = () => true;
  let sourceCurrent = true;
  const session = createMobileStandaloneLookup(
    () => sourceCurrent,
    () => true,
  );
  session.submit("the external expression");
  await flush();
  const sendCurrent = jest.mocked(streamStandaloneExplanation).mock.calls[0][2];
  expect(sendCurrent?.()).toBe(true);
  const remoteReads = {
    catalog: jest.mocked(dictionaryApi.listSources).mock.calls.length,
    lookup: jest.mocked(dictionaryApi.lookupSource).mock.calls.length,
  };
  sourceCurrent = false;
  // The real transport can consult this synchronous native lifetime fence even
  // before React sees native completion/background and disposes the screen.
  expect(sendCurrent?.()).toBe(false);
  session.accessChanged();
  expect(session.getSnapshot()).toMatchObject({
    text: "",
    brief: null,
    detail: null,
  });
  session.submit("hello");
  await flush();
  expect(dictionaryApi.listSources).toHaveBeenCalledTimes(remoteReads.catalog);
  expect(dictionaryApi.lookupSource).toHaveBeenCalledTimes(remoteReads.lookup);
  expect(streamStandaloneExplanation).toHaveBeenCalledTimes(1);
  session.dispose();
});
