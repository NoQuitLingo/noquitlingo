import tailwindScrollbar from "tailwind-scrollbar";

/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: {
          base: "#F4F5F7",
          subtle: "#EEF1F5",
          surface: "#F9FAFB",
          elevated: "#FFFFFF",
          overlay: "rgb(17 24 39 / <alpha-value>)",
          gradient: {
            start: "#FAFBFD",
            end: "#EDF1F6",
          },
        },
        text: {
          primary: "#1B1F24",
          secondary: "#4B5563",
          muted: "#6B7280",
          inverse: "#FFFFFF",
        },
        border: {
          DEFAULT: "rgb(221 225 231 / <alpha-value>)",
          subtle: "rgb(232 235 240 / <alpha-value>)",
          hover: "rgb(27 31 36 / <alpha-value>)",
        },
        accent: {
          primary: "rgb(28 28 30 / <alpha-value>)",
          secondary: "rgb(142 142 147 / <alpha-value>)",
          danger: "rgb(255 68 68 / <alpha-value>)",
          info: "rgb(79 70 229 / <alpha-value>)",
          warning: "rgb(178 106 0 / <alpha-value>)",
          success: "rgb(22 101 52 / <alpha-value>)",
        },
        semantic: {
          info: {
            DEFAULT: "#2563EB",
            container: "#E8F0FF",
          },
          success: {
            DEFAULT: "#2E7D32",
            container: "#E8F5E9",
          },
          warning: {
            DEFAULT: "#B26A00",
            container: "#FFF3E0",
          },
          danger: {
            DEFAULT: "#C62828",
            container: "#FDECEA",
          },
        },
        chart: {
          1: "#0072B2",
          2: "#E69F00",
          3: "#009E73",
          4: "#CC79A7",
          5: "#D55E00",
          6: "#56B4E9",
        },
        neon: {
          green: "rgb(0 255 148 / <alpha-value>)",
          cyan: "rgb(0 212 255 / <alpha-value>)",
          purple: "rgb(155 89 182 / <alpha-value>)",
          pink: "rgb(255 0 128 / <alpha-value>)",
          lime: "rgb(180 255 0 / <alpha-value>)",
          magenta: "rgb(255 0 255 / <alpha-value>)",
          yellow: "rgb(255 230 0 / <alpha-value>)",
          gold: "rgb(255 215 0 / <alpha-value>)",
        },
        category: {
          orange: "rgb(249 115 22 / <alpha-value>)",
          blue: "rgb(59 130 246 / <alpha-value>)",
          amber: "rgb(245 158 11 / <alpha-value>)",
          red: "rgb(239 68 68 / <alpha-value>)",
          gray: "rgb(107 114 128 / <alpha-value>)",
          indigo: "rgb(99 102 241 / <alpha-value>)",
          yellow: "rgb(234 179 8 / <alpha-value>)",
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
          1: "rgba(28, 28, 30, 0.02)",
          2: "rgba(28, 28, 30, 0.06)",
        },
      },
      fontFamily: {
        sans: ["Avenir Next", "Segoe UI", "Noto Sans", "sans-serif"],
        serif: ["DM Serif Display", "Iowan Old Style", "Georgia", "serif"],
        mono: ["JetBrains Mono", "SF Mono", "monospace"],
      },
      boxShadow: {
        soft: "0 6px 24px rgba(17, 17, 19, 0.08)",
        accent: "0 6px 18px rgba(17, 17, 19, 0.14)",
        glow: "0 0 36px rgba(28, 28, 30, 0.08)",
        card: "0 12px 36px rgba(17, 17, 19, 0.12)",
        float: "0 18px 48px rgba(17, 17, 19, 0.16)",
      },
      backgroundImage: {
        grid: "linear-gradient(rgba(28, 28, 30, 0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(28, 28, 30, 0.03) 1px, transparent 1px)",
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
  plugins: [tailwindScrollbar({ nocompatible: true })],
};
