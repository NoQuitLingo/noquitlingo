const { availableParallelism } = require("node:os");
const expoPreset = require("jest-expo/jest-preset");

module.exports = {
  preset: "jest-expo",
  // Preserve the half-CPU budget while bounding cold-transform pressure.
  maxWorkers: Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2))),
  // Transform the ESM packages used by local data and Expo Router.
  transformIgnorePatterns: expoPreset.transformIgnorePatterns.map((pattern) =>
    pattern.replace(
      "(.pnpm|",
      "(.pnpm|@noble/hashes|parse5|css-tree|entities|decode-uri-component|",
    ),
  ),
  rootDir: ".",
  setupFilesAfterEnv: ["<rootDir>/src/test/jestSetup.ts"],
  testMatch: ["<rootDir>/src/**/*.jest.test.ts?(x)"],
  moduleNameMapper: {
    "^@noquitlingo/language-core$":
      "<rootDir>/../../packages/language-core/src/index.ts",
    "^@noquitlingo/language-core/contracts$":
      "<rootDir>/../../packages/language-core/src/contracts.js",
    "^@noquitlingo/shared/speech/nano/use-preparation$":
      "<rootDir>/../../packages/shared/src/speech/nano/usePreparation.ts",
    "^@noquitlingo/shared/local-dictionaries/presentation-view-model$":
      "<rootDir>/../../packages/shared/src/hooks/useDictionaryPresentation.ts",
    "^@noquitlingo/shared/local-dictionaries/entries-view-model$":
      "<rootDir>/../../packages/shared/src/hooks/useDeviceDictionaryEntries.ts",
    "^@noquitlingo/shared/local-dictionaries/view-model$":
      "<rootDir>/../../packages/shared/src/hooks/useDeviceDictionaryCatalog.ts",
    "^@noquitlingo/shared/local-dictionaries/(.*)$":
      "<rootDir>/../../packages/shared/src/localDictionaries/$1",
    "^@noquitlingo/shared/local-dictionaries$":
      "<rootDir>/../../packages/shared/src/localDictionaries/index.ts",
    "^@noquitlingo/shared/feature-release$":
      "<rootDir>/../../packages/shared/src/featureRelease.ts",
    "^@noquitlingo/shared/release-notes$":
      "<rootDir>/../../packages/shared/src/releaseNotes/index.ts",
    "^@noquitlingo/shared/open-source-licenses$":
      "<rootDir>/../../packages/shared/src/openSourceLicenses/index.ts",
    "^@noquitlingo/shared/seek-tap-sequence$":
      "<rootDir>/../../packages/shared/src/hooks/useSeekTapSequence.ts",
    "^@noquitlingo/shared/reader-chrome$":
      "<rootDir>/../../packages/shared/src/hooks/useReaderChrome.ts",
    "^@noquitlingo/shared/podcast-media$":
      "<rootDir>/../../packages/shared/src/podcastMedia.ts",
    "^@noquitlingo/shared/feedback$":
      "<rootDir>/../../packages/shared/src/utils/actionFailureFeedback.ts",
    "^@noquitlingo/shared/navigation-icon-motion$":
      "<rootDir>/../../packages/shared/src/navigationIconMotion.ts",
    "^@noquitlingo/shared/mini-player-bloom$":
      "<rootDir>/../../packages/shared/src/miniPlayerBloom.ts",
    "^@noquitlingo/shared/page-progress$":
      "<rootDir>/../../packages/shared/src/pageProgress.ts",
    "^@noquitlingo/shared/pdf-reader$":
      "<rootDir>/../../packages/shared/src/pdfReader.ts",
    "^@noquitlingo/shared/current-activity$":
      "<rootDir>/../../packages/shared/src/currentActivity/index.ts",
    "^@noquitlingo/shared/client-cache$":
      "<rootDir>/../../packages/shared/src/clientCache/index.ts",
    "^@noquitlingo/shared/client-cache/react-query$":
      "<rootDir>/../../packages/shared/src/hooks/clientReadQueryLifecycle.ts",
    "^@noquitlingo/shared/local-data$":
      "<rootDir>/../../packages/shared/src/localData/index.ts",
    "^@noquitlingo/shared/pdf-annotations$":
      "<rootDir>/../../packages/shared/src/pdfAnnotations/index.ts",
    "^@noquitlingo/api/(?:src/)?(.*)$": "<rootDir>/../../packages/api/src/$1",
    "^@noquitlingo/shared/(.*)$": "<rootDir>/../../packages/shared/src/$1",
    "^@noquitlingo/store/(.*)$": "<rootDir>/../../packages/store/src/$1",
    "^@noquitlingo/ui-tokens/generated/nativewind/preset$":
      "<rootDir>/../../packages/ui-tokens/generated/nativewind/preset.cjs",
    "^@noquitlingo/ui-tokens/generated/(.*)$":
      "<rootDir>/../../packages/ui-tokens/generated/$1",
    "^@noquitlingo/ui-tokens$":
      "<rootDir>/../../packages/ui-tokens/generated/js/index.js",
    "^react-native-mmkv$": "<rootDir>/src/test/reactNativeMMKVMock.ts",
  },
};
