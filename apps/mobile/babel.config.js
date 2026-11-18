module.exports = function (api) {
  const isTest = api.env("test");
  return {
    presets: [
      ["babel-preset-expo", { jsxImportSource: "nativewind" }],
      "nativewind/babel",
    ],
    plugins: [
      // Jest runs CommonJS; Metro owns dynamic imports in the actual app.
      ...(isTest ? ["@babel/plugin-transform-dynamic-import"] : []),
      "babel-plugin-transform-import-meta",
      "react-native-worklets/plugin",
    ],
  };
};
