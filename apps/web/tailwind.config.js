import tokenPreset from "@lumoralingo/ui-tokens/generated/tailwind/preset";
import tailwindScrollbar from "tailwind-scrollbar";

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./.storybook/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  presets: [tokenPreset],
  plugins: [tailwindScrollbar({ nocompatible: true })],
};
