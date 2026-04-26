/** @type {import('tailwindcss').Config} */
import { platformSelect } from "nativewind/theme";

module.exports = {
  content: [
    "./app/**/*.{js,jsx,ts,tsx}",
    "./src/**/*.{js,jsx,ts,tsx}",
    "../../packages/**/*.{js,jsx,ts,tsx}",
  ],
  presets: [require("nativewind/preset")],
  corePlugins: {
    aspectRatio: false,
  },
  theme: {
    extend: {
      colors: {
        bg: {
          base: "#f4f5f7",
          subtle: "#eef1f5",
          surface: "#f9fafb",
          elevated: "#ffffff",
          overlay: "#111827",
          gradient: {
            start: "#fafbfd",
            end: "#edf1f6",
          },
        },
        text: {
          primary: "#1b1f24",
          secondary: "#4b5563",
          muted: "#6b7280",
          inverse: "#ffffff",
        },
        border: {
          DEFAULT: "#dde1e7",
          subtle: "#e8ebf0",
          hover: "#1b1f24",
        },
        accent: {
          primary: "rgb(28 28 30)",
          secondary: "rgb(142 142 147)",
          danger: "rgb(255 68 68)",
          info: "rgb(79 70 229)",
          warning: "rgb(178 106 0)",
          success: "rgb(46 125 50)",
        },
        semantic: {
          info: "rgb(37 99 235)",
          success: "rgb(46 125 50)",
          warning: "rgb(178 106 0)",
          danger: "rgb(198 40 40)",
        },
        neon: {
          green: "rgb(160 170 186)",
          cyan: "rgb(142 142 147)",
          purple: "rgb(128 146 176)",
          pink: "rgb(198 142 156)",
          lime: "rgb(164 186 132)",
          magenta: "rgb(172 136 176)",
          yellow: "rgb(198 178 132)",
          gold: "rgb(202 176 136)",
        },
        category: {
          orange: "rgb(249 115 22)",
          blue: "rgb(59 130 246)",
          amber: "rgb(245 158 11)",
          red: "rgb(239 68 68)",
          gray: "rgb(107 114 128)",
          indigo: "rgb(99 102 241)",
          yellow: "rgb(234 179 8)",
        },
        light: {
          surface: "#FFFFFF",
          border: "#E5E5E5",
          text: "#1A1A1A",
          muted: "#666666",
        },
        glass: {
          bg: "rgba(255, 255, 255, 0.85)",
          border: "rgba(28, 28, 30, 0.08)",
          hover: "rgba(255, 255, 255, 0.96)",
        },
        surface: {
          1: "rgba(255, 255, 255, 0.75)",
          2: "rgba(255, 255, 255, 0.92)",
        },
      },
      fontFamily: {
        sans: ["Inter", "system-ui", "sans-serif"],
        serif: ["Merriweather", "Georgia", "serif"],
        mono: ["JetBrains Mono", "monospace"],
      },
      boxShadow: {
        soft: "0 6px 24px rgba(28, 28, 30, 0.08)",
        accent: "0 6px 18px rgba(28, 28, 30, 0.14)",
        glow: "0 0 36px rgba(28, 28, 30, 0.08)",
        card: "0 12px 36px rgba(28, 28, 30, 0.12)",
        float: "0 18px 48px rgba(28, 28, 30, 0.16)",
      },
      backgroundImage: {
        grid: "linear-gradient(rgba(27, 31, 36, 0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(27, 31, 36, 0.03) 1px, transparent 1px)",
      },
      backgroundSize: {
        grid: "60px 60px",
      },
      borderRadius: {
        "2xl": "1rem",
        "3xl": "1.5rem",
        "4xl": "2rem",
      },
    },
  },
  plugins: [],
};
