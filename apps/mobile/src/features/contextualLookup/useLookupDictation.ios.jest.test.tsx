import { act, renderHook } from "@testing-library/react-native";
import {
  useSettingsStore,
  waitForSettingsStoreHydration,
} from "@noquitlingo/store";

import { useLookupDictation } from "./useLookupDictation.ios";
import { useNativeDictation } from "./useNativeDictation";

jest.mock("./useNativeDictation", () => ({
  useNativeDictation: jest.fn(),
}));
jest.mock("../ai-consent/useAiPermissions", () => ({
  useAiFeaturePermission: jest.fn(() => ({
    allowed: true,
    canUse: () => true,
    confirm: async () => true,
    request: async () => true,
  })),
}));

const options = {
  maxChars: 2_000,
  onChange: jest.fn(),
  sessionKey: "dictation-language",
  value: "",
};
const nativeDictation = jest.mocked(useNativeDictation);

beforeAll(() => waitForSettingsStoreHydration());
beforeEach(() => {
  jest.clearAllMocks();
  useSettingsStore.setState({
    iosDictationLocale: "explanation",
    explanationLocale: "zh-CN",
    uiLocalePreference: "de-DE",
  });
});

it("defaults new preferences to following explanation language", () => {
  expect(useSettingsStore.getInitialState().iosDictationLocale).toBe(
    "explanation",
  );
});

it("follows explanation changes independently of the interface language", () => {
  renderHook(() => useLookupDictation(options));
  expect(nativeDictation).toHaveBeenLastCalledWith(
    expect.objectContaining({ speechLocale: "zh-CN" }),
  );
  act(() => {
    useSettingsStore.setState({ uiLocalePreference: "ja-JP" });
  });
  expect(nativeDictation).toHaveBeenLastCalledWith(
    expect.objectContaining({ speechLocale: "zh-CN" }),
  );
  act(() => {
    useSettingsStore.getState().setExplanationLocale("fr-FR");
  });
  expect(nativeDictation).toHaveBeenLastCalledWith(
    expect.objectContaining({ speechLocale: "fr-FR" }),
  );
});

it("keeps an explicit dictation language when explanation language changes", () => {
  useSettingsStore.getState().setIosDictationLocale("ja-JP");
  renderHook(() => useLookupDictation(options));
  act(() => {
    useSettingsStore.getState().setExplanationLocale("fr-FR");
  });
  expect(nativeDictation).toHaveBeenLastCalledWith(
    expect.objectContaining({ speechLocale: "ja-JP" }),
  );
});

it("uses the explanation fallback rather than the interface locale before initialization", () => {
  useSettingsStore.setState({ explanationLocale: null });
  renderHook(() => useLookupDictation(options));
  expect(nativeDictation).toHaveBeenLastCalledWith(
    expect.objectContaining({ speechLocale: "en-US" }),
  );
});

it.each([
  ["app", "explanation"],
  ["ja-JP", "ja-JP"],
])("restores persisted %s as %s", (persisted, expected) => {
  const restored = useSettingsStore.persist.getOptions().merge!(
    { iosDictationLocale: persisted },
    useSettingsStore.getState(),
  );
  expect(restored.iosDictationLocale).toBe(expected);
});
