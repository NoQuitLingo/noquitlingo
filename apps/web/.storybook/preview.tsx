import type { Preview } from "@storybook/react-vite";
import { MINIMAL_VIEWPORTS } from "storybook/viewport";
import { resolveThemeId } from "@lumoralingo/shared/theme";

import "@lumoralingo/ui-tokens/generated/css";
import "../src/index.css";
import { WebThemeScope } from "../src/theme";

const lumoraViewports = {
  lumoraMobileWeb: {
    name: "Lumora Mobile Web",
    styles: { width: "390px", height: "844px" },
    type: "mobile",
  },
  lumoraDesktop: {
    name: "Lumora Desktop",
    styles: { width: "1440px", height: "1024px" },
    type: "desktop",
  },
} as const;

const preview: Preview = {
  tags: ["autodocs"],
  globalTypes: {
    theme: {
      description: "Active LumoraLingo theme",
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
        ...lumoraViewports,
      },
    },
  },
  initialGlobals: {
    theme: "light",
    viewport: { value: "lumoraDesktop", isRotated: false },
  },
  decorators: [
    (Story, context) => {
      const theme = resolveThemeId(
        context.parameters.theme ?? context.globals.theme,
      );

      return (
        <WebThemeScope
          theme={theme}
          className={
            context.parameters.layout === "fullscreen"
              ? "min-h-screen bg-surface-canvas text-text-primary"
              : "min-h-screen bg-surface-canvas p-4 text-text-primary md:p-8"
          }
        >
          <Story />
        </WebThemeScope>
      );
    },
  ],
};

export default preview;
