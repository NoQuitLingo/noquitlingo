import React from "react";
import { View } from "react-native";
import { render, screen } from "@testing-library/react-native";
import { cssInterop, StyleSheet, vars } from "nativewind";
import { themeVariablesByTheme } from "./tokens";

const {
  cssToReactNativeRuntime,
} = require("react-native-css-interop/css-to-rn");
const postcss = require("postcss");
const tailwindcss = require("tailwindcss");
const mobileTailwindConfig = require("../../tailwind.config.js");
const StyledView = cssInterop(View, { className: "style" });

beforeAll(async () => {
  const result = await postcss([
    tailwindcss({
      ...mobileTailwindConfig,
      content: [
        {
          raw: "border border-border-default border-border-default/50 border-border-input bg-action-ghost-bg",
        },
      ],
      corePlugins: { ...mobileTailwindConfig.corePlugins, preflight: false },
    }),
  ]).process("@tailwind utilities;", { from: undefined });
  StyleSheet.registerCompiled(cssToReactNativeRuntime(result.css));
});

it.each(["light", "dark"] as const)(
  "renders generated NativeWind alpha correctly in %s",
  (theme) => {
    render(
      <StyledView style={vars(themeVariablesByTheme[theme])}>
        <StyledView testID="border" className="border border-border-default" />
        <StyledView
          testID="half-border"
          className="border border-border-default/50"
        />
        <StyledView
          testID="input-border"
          className="border border-border-input"
        />
        <StyledView testID="ghost" className="bg-action-ghost-bg" />
      </StyledView>,
    );
    expect(screen.getByTestId("border")).toHaveStyle({
      borderColor:
        theme === "dark"
          ? "rgba(255, 255, 255, 0.1)"
          : "rgba(229, 229, 229, 1)",
    });
    expect(screen.getByTestId("half-border")).toHaveStyle({
      borderColor:
        theme === "dark"
          ? "rgba(255, 255, 255, 0.05)"
          : "rgba(229, 229, 229, 0.5)",
    });
    expect(screen.getByTestId("input-border")).toHaveStyle({
      borderColor:
        theme === "dark"
          ? "rgba(255, 255, 255, 0.15)"
          : "rgba(229, 229, 229, 1)",
    });
    expect(screen.getByTestId("ghost")).toHaveStyle({
      backgroundColor: "rgba(0, 0, 0, 0)",
    });
  },
);
