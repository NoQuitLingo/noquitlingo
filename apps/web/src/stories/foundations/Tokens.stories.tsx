import type { Meta, StoryObj } from "@storybook/react-vite";
import tokenRows from "@lumoralingo/ui-tokens/generated/docs/tokens.table.json";

import { StorySection } from "../storybook-layout";

type TokenRow = {
  name: string;
  path: string;
  layer: string;
  type: string;
  resolvedValue: string;
  webCssVar?: string | null;
};

const rows = tokenRows as TokenRow[];
const colorRows = rows.filter((row) => row.type === "color").slice(0, 80);
const spacingRows = rows.filter((row) => row.type === "dimension").slice(0, 24);

const meta = {
  title: "Foundations/Tokens",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Colors: Story = {
  render: () => (
    <StorySection
      title="Color Tokens"
      description="Generated token documentation; edit source tokens, never generated output."
    >
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {colorRows.map((row) => (
          <div
            key={row.path}
            className="rounded-xl border border-border bg-bg-elevated p-3"
          >
            <div
              className="mb-3 h-12 rounded-lg border border-border"
              style={{ background: row.resolvedValue }}
            />
            <p className="font-mono text-xs text-text-primary">{row.path}</p>
            <p className="mt-1 font-mono text-[11px] text-text-muted">
              {row.webCssVar ?? row.resolvedValue}
            </p>
          </div>
        ))}
      </div>
    </StorySection>
  ),
};

export const Dimensions: Story = {
  render: () => (
    <StorySection
      title="Dimension Tokens"
      description="Spacing and radius values from generated token docs."
    >
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {spacingRows.map((row) => (
          <div
            key={row.path}
            className="rounded-xl border border-border bg-bg-elevated p-3"
          >
            <p className="font-mono text-xs text-text-primary">{row.path}</p>
            <div className="mt-3 flex items-center gap-3">
              <div
                className="h-3 rounded-full bg-accent-primary"
                style={{ width: row.resolvedValue }}
              />
              <span className="font-mono text-[11px] text-text-muted">
                {row.resolvedValue}
              </span>
            </div>
          </div>
        ))}
      </div>
    </StorySection>
  ),
};
