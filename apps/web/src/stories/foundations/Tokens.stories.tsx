import type { Meta, StoryObj } from "@storybook/react-vite";
import tokenRows from "@lumoralingo/ui-tokens/generated/docs/tokens.table.json";

import { StorySection } from "../storybook-layout";

type TokenRow = {
  name: string;
  path: string;
  layer: string;
  type: string;
  resolvedValue: TokenValue;
  webCssVar?: string | null;
};

type TokenValue =
  | string
  | number
  | boolean
  | null
  | TokenValue[]
  | { [key: string]: TokenValue };

const formatTokenValue = (value: TokenValue): string => {
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  return JSON.stringify(value, null, 2);
};

const toCssValue = (value: TokenValue): string | undefined => {
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }

  return undefined;
};

const rows = tokenRows as TokenRow[];
const colorRows = rows.filter((row) => row.type === "color");
const dimensionRows = rows.filter((row) => row.type === "dimension");
const otherRows = rows.filter(
  (row) => row.type !== "color" && row.type !== "dimension",
);

const groupByLayer = (items: TokenRow[]) =>
  items.reduce<Record<string, TokenRow[]>>((groups, row) => {
    const key = row.layer || "unknown";
    groups[key] = groups[key] || [];
    groups[key].push(row);
    return groups;
  }, {});

const colorGroups = groupByLayer(colorRows);
const colorLayerOrder = ["primitive", "semantic", "component"];
const orderedColorGroups = Object.entries(colorGroups).sort(
  ([layerA], [layerB]) => {
    const indexA = colorLayerOrder.indexOf(layerA);
    const indexB = colorLayerOrder.indexOf(layerB);
    const rankA = indexA === -1 ? colorLayerOrder.length : indexA;
    const rankB = indexB === -1 ? colorLayerOrder.length : indexB;
    return rankA - rankB || layerA.localeCompare(layerB);
  },
);

const colorLayerDescriptions: Record<string, string> = {
  primitive: "Base palette values used only as token inputs.",
  semantic: "Product-facing color roles consumed by Web and Mobile UI.",
  component:
    "Generated component and NativeWind fallback aliases. Kept collapsed because these are implementation plumbing, not the primary palette.",
};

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
      description={`${colorRows.length} generated color tokens grouped by source layer. Edit source tokens, never generated output.`}
    >
      <div className="space-y-6">
        {orderedColorGroups.map(([layer, layerRows]) => (
          <details key={layer} className="space-y-3" open={layer !== "component"}>
            <summary className="cursor-pointer list-none space-y-1">
              <h3 className="text-sm font-semibold uppercase tracking-[0.22em] text-text-muted">
                {layer} ({layerRows.length})
              </h3>
              <p className="text-xs text-text-muted">
                {colorLayerDescriptions[layer] ?? "Generated tokens for this source layer."}
              </p>
            </summary>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              {layerRows.map((row) => (
                <div
                  key={row.path}
                  className="rounded-xl border border-border bg-bg-elevated p-3"
                >
                  <div
                    className="mb-3 h-12 rounded-lg border border-border"
                    style={{ background: toCssValue(row.resolvedValue) }}
                  />
                  <p className="font-mono text-xs text-text-primary break-all">
                    {row.path}
                  </p>
                  <p className="mt-1 font-mono text-[11px] text-text-muted break-all">
                    {row.webCssVar ?? formatTokenValue(row.resolvedValue)}
                  </p>
                </div>
              ))}
            </div>
          </details>
        ))}
      </div>
    </StorySection>
  ),
};

export const Dimensions: Story = {
  render: () => (
    <StorySection
      title="Dimension Tokens"
      description={`${dimensionRows.length} generated spacing, radius, and dimension values.`}
    >
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {dimensionRows.map((row) => (
          <div
            key={row.path}
            className="rounded-xl border border-border bg-bg-elevated p-3"
          >
            <p className="font-mono text-xs text-text-primary">{row.path}</p>
            <div className="mt-3 flex items-center gap-3">
              <div
                className="h-3 rounded-full bg-accent-primary"
                style={{ width: toCssValue(row.resolvedValue) }}
              />
              <span className="font-mono text-[11px] text-text-muted">
                {formatTokenValue(row.resolvedValue)}
              </span>
            </div>
          </div>
        ))}
      </div>
    </StorySection>
  ),
};

export const OtherGeneratedTokens: Story = {
  render: () => (
    <StorySection
      title="Other Generated Tokens"
      description="Generated non-color/non-dimension rows such as font families, shadows, strings, and numeric values."
    >
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {otherRows.map((row) => (
          <div
            key={row.path}
            className="rounded-xl border border-border bg-bg-elevated p-3"
          >
            <div className="mb-2 inline-flex rounded-full border border-border bg-bg-base px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-text-muted">
              {row.type}
            </div>
            <p className="font-mono text-xs text-text-primary">{row.path}</p>
            <p className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px] text-text-muted">
              {formatTokenValue(row.resolvedValue)}
            </p>
          </div>
        ))}
      </div>
    </StorySection>
  ),
};
