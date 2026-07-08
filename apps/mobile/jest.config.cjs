module.exports = {
  preset: "jest-expo",
  rootDir: ".",
  setupFilesAfterEnv: ["<rootDir>/src/test/jestSetup.ts"],
  testMatch: ["<rootDir>/src/**/*.jest.test.ts?(x)"],
  moduleNameMapper: {
    "^@lumoralingo/api/(.*)$": "<rootDir>/../../packages/api/src/$1",
    "^@lumoralingo/shared/(.*)$": "<rootDir>/../../packages/shared/src/$1",
    "^@lumoralingo/store/(.*)$": "<rootDir>/../../packages/store/src/$1",
    "^@lumoralingo/ui-tokens/generated/(.*)$":
      "<rootDir>/../../packages/ui-tokens/generated/$1",
    "^@lumoralingo/ui-tokens$":
      "<rootDir>/../../packages/ui-tokens/generated/js/index.js",
    "^react-native-mmkv$": "<rootDir>/src/test/reactNativeMMKVMock.ts",
  },
};
