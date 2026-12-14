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
    "^@lumoralingo/language-core$":
      "<rootDir>/../../packages/language-core/src/index.ts",
    "^@lumoralingo/language-core/contracts$":
      "<rootDir>/../../packages/language-core/src/contracts.js",
    "^@lumoralingo/shared/speech/nano/use-preparation$":
      "<rootDir>/../../packages/shared/src/speech/nano/usePreparation.ts",
    "^@lumoralingo/shared/local-dictionaries/presentation-view-model$":
      "<rootDir>/../../packages/shared/src/hooks/useDictionaryPresentation.ts",
    "^@lumoralingo/shared/local-dictionaries/entries-view-model$":
      "<rootDir>/../../packages/shared/src/hooks/useDeviceDictionaryEntries.ts",
    "^@lumoralingo/shared/local-dictionaries/view-model$":
      "<rootDir>/../../packages/shared/src/hooks/useDeviceDictionaryCatalog.ts",
    "^@lumoralingo/shared/local-dictionaries/(.*)$":
      "<rootDir>/../../packages/shared/src/localDictionaries/$1",
    "^@lumoralingo/shared/local-dictionaries$":
      "<rootDir>/../../packages/shared/src/localDictionaries/index.ts",
    "^@lumoralingo/shared/feature-release$":
      "<rootDir>/../../packages/shared/src/featureRelease.ts",
    "^@lumoralingo/shared/release-notes$":
      "<rootDir>/../../packages/shared/src/releaseNotes/index.ts",
    "^@lumoralingo/shared/open-source-licenses$":
      "<rootDir>/../../packages/shared/src/openSourceLicenses/index.ts",
    "^@lumoralingo/shared/seek-tap-sequence$":
      "<rootDir>/../../packages/shared/src/hooks/useSeekTapSequence.ts",
    "^@lumoralingo/shared/reader-chrome$":
      "<rootDir>/../../packages/shared/src/hooks/useReaderChrome.ts",
    "^@lumoralingo/shared/podcast-media$":
      "<rootDir>/../../packages/shared/src/podcastMedia.ts",
    "^@lumoralingo/shared/feedback$":
      "<rootDir>/../../packages/shared/src/utils/actionFailureFeedback.ts",
    "^@lumoralingo/shared/navigation-icon-motion$":
      "<rootDir>/../../packages/shared/src/navigationIconMotion.ts",
    "^@lumoralingo/shared/mini-player-bloom$":
      "<rootDir>/../../packages/shared/src/miniPlayerBloom.ts",
    "^@lumoralingo/shared/page-progress$":
      "<rootDir>/../../packages/shared/src/pageProgress.ts",
    "^@lumoralingo/shared/pdf-reader$":
      "<rootDir>/../../packages/shared/src/pdfReader.ts",
    "^@lumoralingo/shared/current-activity$":
      "<rootDir>/../../packages/shared/src/currentActivity/index.ts",
    "^@lumoralingo/shared/client-cache$":
      "<rootDir>/../../packages/shared/src/clientCache/index.ts",
    "^@lumoralingo/shared/client-cache/react-query$":
      "<rootDir>/../../packages/shared/src/hooks/clientReadQueryLifecycle.ts",
    "^@lumoralingo/shared/local-data$":
      "<rootDir>/../../packages/shared/src/localData/index.ts",
    "^@lumoralingo/shared/pdf-annotations$":
      "<rootDir>/../../packages/shared/src/pdfAnnotations/index.ts",
    "^@lumoralingo/api/(?:src/)?(.*)$": "<rootDir>/../../packages/api/src/$1",
    "^@lumoralingo/shared/(.*)$": "<rootDir>/../../packages/shared/src/$1",
    "^@lumoralingo/store/(.*)$": "<rootDir>/../../packages/store/src/$1",
    "^@lumoralingo/ui-tokens/generated/nativewind/preset$":
      "<rootDir>/../../packages/ui-tokens/generated/nativewind/preset.cjs",
    "^@lumoralingo/ui-tokens/generated/(.*)$":
      "<rootDir>/../../packages/ui-tokens/generated/$1",
    "^@lumoralingo/ui-tokens$":
      "<rootDir>/../../packages/ui-tokens/generated/js/index.js",
    "^react-native-mmkv$": "<rootDir>/src/test/reactNativeMMKVMock.ts",
  },
};
