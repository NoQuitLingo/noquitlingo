import js from "@eslint/js";
import globals from "globals";
import tseslint from "@typescript-eslint/eslint-plugin";
import tsparser from "@typescript-eslint/parser";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import { defineConfig, globalIgnores } from "eslint/config";

// Keep ordinary destructive decisions on the shared confirmation surface.
// Secure prompts, pickers and non-destructive dialog footers remain independent.
const destructiveDialogButton = {
  selector:
    'JSXOpeningElement[name.name="DialogButton"] > JSXAttribute[name.name="variant"] Literal[value="danger"]',
  message:
    'Use <ConfirmDialog confirmVariant="danger"> for destructive decisions.',
};

const prohibitedDecorativeIconImports = [
  "error",
  {
    paths: [
      {
        name: "lucide-react",
        importNames: ["Sparkles", "WandSparkles"],
        message:
          "Choose an icon that describes the action or content instead of a decorative sparkle icon.",
      },
    ],
  },
];

export default defineConfig([
  globalIgnores([
    ".local",
    ".local/**",
    "dist",
    "candidate_ui",
    "candidate_ui/**",
    "storybook-static",
    "storybook-static/**",
  ]),
  {
    files: ["**/*.{js,jsx}"],
    extends: [
      js.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: "latest",
        ecmaFeatures: { jsx: true },
        sourceType: "module",
      },
    },
    rules: {
      "no-restricted-imports": prohibitedDecorativeIconImports,
      // ESLint 10 tracks JSX references; uppercase names no longer need an exemption.
      "no-unused-vars": ["error", { varsIgnorePattern: "^_" }],
      // Enforce semantic color tokens - prevent hardcoded Tailwind colors
      "no-restricted-syntax": [
        "warn",
        destructiveDialogButton,
        {
          // Match className containing hardcoded color patterns
          selector:
            'JSXAttribute[name.name="className"] Literal[value=/(?:^|\\s)(?:text|bg|border|ring|shadow|outline|fill|stroke)-(?:white|black|zinc|gray|slate|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-?\\d*/]',
          message:
            "Please use semantic color tokens instead of hardcoded Tailwind colors.\n  - text-white -> text-text-primary\n  - bg-zinc-800 -> bg-surface-card\n  - border-gray-700 -> border-border\n  read tailwind.config.js for color system.",
        },
        {
          // Match text-white or text-black specifically (common cases)
          selector:
            'JSXAttribute[name.name="className"] Literal[value=/(?:^|\\s)(?:text-white|text-black|bg-white|bg-black)(?:\\s|$)/]',
          message:
            "Please use semantic color tokens instead of hardcoded Tailwind colors.\n  - text-white -> text-text-primary\n  - text-black -> text-surface-canvas or component specific color\n  - bg-white -> bg-surface-raised\n  - bg-black -> bg-surface-inverse",
        },
      ],
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 2020,
        sourceType: "module",
        ecmaFeatures: { jsx: true },
        project: "./tsconfig.eslint.json",
        // ESLint 10 discovers configs from each file, even from the repo root.
        tsconfigRootDir: import.meta.dirname,
      },
      globals: globals.browser,
    },
    plugins: {
      "@typescript-eslint": tseslint,
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      "no-restricted-imports": prohibitedDecorativeIconImports,
      "no-restricted-syntax": ["error", destructiveDialogButton],
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/explicit-function-return-type": "off",
      "@typescript-eslint/explicit-module-boundary-types": "off",
      ...reactHooks.configs.recommended.rules,
      // React Compiler-oriented rules are too aggressive for current codebase.
      // Keep classic hooks safety rules enabled and phase these in later.
      "react-hooks/immutability": "off",
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/preserve-manual-memoization": "off",
      "react-refresh/only-export-components": "warn",
    },
  },
  {
    files: ["src/**/*.{js,jsx,ts,tsx}"],
    ignores: ["src/test/**", "src/**/*.test.*", "src/**/*.spec.*"],
    rules: {
      "no-console": "error",
      "no-restricted-globals": ["error", "alert", "confirm", "prompt"],
      "no-restricted-properties": [
        "error",
        ...["window", "globalThis", "self"].flatMap((object) =>
          ["alert", "confirm", "prompt"].map((property) => ({
            object,
            property,
            message:
              "Use a shared accessible dialog rather than a native browser dialog.",
          })),
        ),
      ],
    },
  },
  {
    // These sinks sanitize and bound diagnostics; callers must use their APIs.
    files: [
      "src/components/content/registry.ts",
      "src/utils/actionFailureReporting.ts",
      "src/utils/logBridge.ts",
    ],
    rules: { "no-console": "off" },
  },
  {
    files: ["vite.config.js", "postcss.config.js", "tailwind.config.js"],
    languageOptions: {
      globals: globals.node,
    },
  },
]);
