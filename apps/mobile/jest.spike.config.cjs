module.exports = {
  preset: "jest-expo",
  rootDir: ".",
  setupFilesAfterEnv: ["<rootDir>/src/test/jestSpikeSetup.ts"],
  testMatch: ["<rootDir>/jest-spike/**/*.test.ts?(x)"],
  moduleNameMapper: {
    "^@lumoralingo/api/(.*)$": "<rootDir>/../../packages/api/src/$1",
    "^@lumoralingo/shared/(.*)$": "<rootDir>/../../packages/shared/src/$1",
    "^@lumoralingo/store/(.*)$": "<rootDir>/../../packages/store/src/$1",
    "^@lumoralingo/ui-tokens/(.*)$":
      "<rootDir>/../../packages/ui-tokens/src/$1",
  },
};
