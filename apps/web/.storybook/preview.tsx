import type { Preview } from "@storybook/react-vite";
import { MINIMAL_VIEWPORTS } from "storybook/viewport";
import { resolveThemeId } from "@noquitlingo/shared/theme";
import { I18nProvider } from "@noquitlingo/i18n/react";

import "@noquitlingo/ui-tokens/generated/css";
import "../src/index.css";
import { WebThemeScope } from "../src/theme";
import { initializeWebI18n } from "../src/i18n/webI18n";

const noQuitLingoViewports = {
  noQuitLingoMobileWeb: {
    name: "NoQuitLingo Mobile Web",
    styles: { width: "390px", height: "844px" },
    type: "mobile",
  },
  noQuitLingoDesktop: {
    name: "NoQuitLingo Desktop",
    styles: { width: "1440px", height: "1024px" },
    type: "desktop",
  },
} as const;

// Share the same isolated translator with React consumers and imperative
// feedback mappers, without reading/writing app preferences or page metadata.
const storyI18nRuntime = initializeWebI18n({
  preference: "en-US",
  preferredLanguages: ["en-US"],
  storage: null,
  document: null,
}).then(({ runtime }) => runtime);

const preview: Preview = {
  tags: ["autodocs"],
  loaders: [async () => ({ i18nRuntime: await storyI18nRuntime })],
  globalTypes: {
    theme: {
      description: "Active NoQuitLingo theme",
      toolbar: {
        icon: "paintbrush",
        items: [
          { value: "light", title: "Light" },
          { value: "dark", title: "Dark" },
        ],
        dynamicTitle: true,
      },
    },
  },
  parameters: {
    a11y: { test: "todo" },
    controls: {
      matchers: {
        color: /(background|color)$/i,
        date: /Date$/i,
      },
    },
    viewport: {
      options: {
        ...MINIMAL_VIEWPORTS,
        ...noQuitLingoViewports,
      },
    },
  },
  initialGlobals: {
    theme: "light",
    viewport: { value: "noQuitLingoDesktop", isRotated: false },
  },
  decorators: [
    (Story, context) => {
      const theme = resolveThemeId(
        context.parameters.theme ?? context.globals.theme,
      );

      return (
        <I18nProvider runtime={context.loaded.i18nRuntime}>
          <WebThemeScope
            theme={theme}
            dir={context.loaded.i18nRuntime.direction}
            lang={context.loaded.i18nRuntime.locale}
            className={
              context.parameters.layout === "fullscreen"
                ? "min-h-screen bg-surface-canvas text-text-primary lg:bg-surface-desktopCanvas"
                : "min-h-screen bg-surface-canvas p-4 text-text-primary md:p-8 lg:bg-surface-desktopCanvas"
            }
          >
            <Story />
          </WebThemeScope>
        </I18nProvider>
      );
    },
  ],
};

export default preview;
