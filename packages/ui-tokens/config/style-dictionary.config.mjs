import { formatCssVariables } from "./formats/css-variables.mjs";
import { formatRnTokens } from "./formats/rn-tokens.mjs";
import { formatTailwindPreset } from "./formats/tailwind-preset.mjs";
import { rgbTripletTransform } from "./transforms/rgb-triplet.mjs";
import { rnNumberTransform } from "./transforms/rn-number.mjs";
import { rnShadowTransform } from "./transforms/rn-shadow.mjs";

export const transforms = [
  rgbTripletTransform,
  rnNumberTransform,
  rnShadowTransform,
];

export const formats = {
  "noquitlingo/css/variables": ({ dictionary, file }) =>
    formatCssVariables(dictionary.allTokens, file.options),
  "noquitlingo/tailwind/preset": (args) => formatTailwindPreset(args),
  "noquitlingo/rn/tokens": (args) => formatRnTokens(args),
};

const hookTransforms = Object.fromEntries(
  transforms.map(({ name, ...transform }) => [name, transform]),
);

export default {
  usesDtcg: true,
  source: [
    "tokens/primitive/**/*.json",
    "tokens/semantic/**/*.json",
    "tokens/component/**/*.json",
    "tokens/engineering/**/*.json",
  ],
  hooks: {
    transforms: hookTransforms,
    formats,
  },
  platforms: {
    css: {
      transforms: ["name/kebab"],
      buildPath: "generated/css/",
      files: [
        {
          destination: "variables.css",
          format: "noquitlingo/css/variables",
        },
        {
          destination: "variables.rgb.css",
          format: "noquitlingo/css/variables",
          options: { includeRgb: true },
        },
      ],
    },
    tailwind: {
      transforms: ["name/kebab"],
      buildPath: "generated/tailwind/",
      files: [
        {
          destination: "preset.cjs",
          format: "noquitlingo/tailwind/preset",
          options: { module: "cjs" },
        },
        {
          destination: "preset.mjs",
          format: "noquitlingo/tailwind/preset",
          options: { module: "esm" },
        },
      ],
    },
    rn: {
      transforms: [
        "name/camel",
        "noquitlingo/rn/number",
        "noquitlingo/rn/shadow",
      ],
      buildPath: "generated/rn/",
      files: [
        {
          destination: "tokens.js",
          format: "noquitlingo/rn/tokens",
        },
      ],
    },
  },
};
