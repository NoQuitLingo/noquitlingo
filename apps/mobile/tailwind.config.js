const tokenPreset = require("@lumoralingo/ui-tokens/generated/nativewind/preset");

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./app/**/*.{js,jsx,ts,tsx}",
    "./src/**/*.{js,jsx,ts,tsx}",
    "../../packages/**/*.{js,jsx,ts,tsx}",
  ],
  presets: [require("nativewind/preset"), tokenPreset],
  corePlugins: {
    aspectRatio: false,
  },
  plugins: [],
};
