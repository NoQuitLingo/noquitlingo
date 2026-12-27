import type { Meta, StoryObj } from "@storybook/react-vite";
import tokenRows from "@noquitlingo/ui-tokens/generated/docs/tokens.table.json";

import { StorySection } from "../storybook-layout";

type TokenValue =
  | string
  | number
  | boolean
  | null
  | TokenValue[]
  | { [key: string]: TokenValue };

type TokenRow = {
  path: string;
  type: string;
  resolvedValue: TokenValue;
  webCssVar?: string | null;
};

const rows = tokenRows as TokenRow[];
const nativeWindFallbackRows = rows.filter((row) =>
  row.path.startsWith("engineering.nativeWindFallbacks."),
);
const rnSurfaceRows = rows.filter((row) =>
  row.path.startsWith("engineering.rn.surfaceStyles."),
);
const rnStatusRows = rows.filter((row) =>
  row.path.startsWith("engineering.rn.statusStyles."),
);

const formatTokenValue = (value: TokenValue): string => {
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  return JSON.stringify(value, null, 2);
};

const TokenGrid = ({ items }: { items: TokenRow[] }) => (
  <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
    {items.map((row) => (
      <div
        key={row.path}
        className="rounded-xl border border-border bg-surface-raised p-3"
      >
        <div className="mb-2 inline-flex rounded-full border border-border bg-surface-canvas px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-text-muted">
          {row.type}
        </div>
        <p className="font-mono text-xs text-text-primary break-all">
          {row.path}
        </p>
        <p className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px] text-text-muted">
          {row.webCssVar ?? formatTokenValue(row.resolvedValue)}
        </p>
      </div>
    ))}
  </div>
);

const meta = {
  title: "Engineering/Token Outputs",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const NativeWindFallbackAliases: Story = {
  name: "NativeWind Fallback Aliases",
  render: () => (
    <StorySection
      title="NativeWind Fallback Aliases"
      description={`${nativeWindFallbackRows.length} generated implementation aliases consumed through approved NativeWind wrappers.`}
    >
      <TokenGrid items={nativeWindFallbackRows} />
    </StorySection>
  ),
};

export const RnSurfaceStyles: Story = {
  name: "RN Surface Styles",
  render: () => (
    <StorySection
      title="RN Surface Styles"
      description={`${rnSurfaceRows.length} generated React Native surface style tokens consumed through approved wrappers.`}
    >
      <TokenGrid items={rnSurfaceRows} />
    </StorySection>
  ),
};

export const RnStatusStyles: Story = {
  name: "RN Status Styles",
  render: () => (
    <StorySection
      title="RN Status Styles"
      description={`${rnStatusRows.length} generated React Native status style tokens consumed through approved wrappers.`}
    >
      <TokenGrid items={rnStatusRows} />
    </StorySection>
  ),
};

export const AllGeneratedArtifacts: Story = {
  name: "All Generated Artifacts",
  render: () => (
    <StorySection
      title="All Generated Artifacts"
      description={`${rows.length} generated token documentation rows across all source layers and output targets.`}
    >
      <TokenGrid items={rows} />
    </StorySection>
  ),
};
