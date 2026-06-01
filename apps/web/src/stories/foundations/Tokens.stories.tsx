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

type ColorSubgroup = {
  label: string;
  rows: TokenRow[];
  renderAsRamp?: boolean;
  rampPath?: string;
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

const colorLayerCollapsedHints: Record<string, string> = {
  component: "Click to expand generated fallback aliases.",
};

const titleCase = (value: string) =>
  value
    .split(/[-.]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

const getColorSubgroupKey = (row: TokenRow) => {
  const parts = row.path.split(".");
  if (parts[0] === "color" && parts[1] === "palette") {
    return `palette.${parts[2] ?? "other"}`;
  }
  if (parts[0] === "color") {
    return parts[1] ?? "other";
  }
  if (parts[0] === "component") {
    return parts[1] ?? "component";
  }
  return parts[0] ?? "other";
};

const colorSubgroupOrder = [
  "core",
  "neutral",
  "palette.slate",
  "palette.accent",
  "palette.semantic",
  "text",
  "bg",
  "border",
  "accent",
  "semantic",
  "study",
  "nativeWindFallbacks",
];

const colorSubgroupLabels: Record<string, string> = {
  core: "Core",
  neutral: "Neutral Ramp",
  "palette.slate": "Slate Ramp",
  "palette.accent": "Palette Accent",
  "palette.semantic": "Palette Status",
  text: "Text",
  bg: "Background",
  border: "Border",
  accent: "Accent",
  semantic: "Semantic Status",
  study: "Study Highlights",
  nativeWindFallbacks: "NativeWind Fallbacks",
};

const rampSubgroups = new Set(["neutral", "palette.slate"]);

const getRampPath = (subgroupKey: string) => {
  if (subgroupKey === "neutral") return "color.neutral";
  if (subgroupKey === "palette.slate") return "color.palette.slate";
  return undefined;
};

const compareColorRows = (a: TokenRow, b: TokenRow) => {
  const aPart = a.path.split(".").at(-1) ?? "";
  const bPart = b.path.split(".").at(-1) ?? "";
  const aNumber = Number(aPart);
  const bNumber = Number(bPart);
  if (Number.isFinite(aNumber) && Number.isFinite(bNumber)) {
    return aNumber - bNumber;
  }
  return a.path.localeCompare(b.path);
};

const groupColorSubgroups = (items: TokenRow[]) => {
  const groups = items.reduce<Record<string, TokenRow[]>>((acc, row) => {
    const key = getColorSubgroupKey(row);
    acc[key] = acc[key] || [];
    acc[key].push(row);
    return acc;
  }, {});

  return Object.entries(groups)
    .map<ColorSubgroup>(([key, subgroupRows]) => ({
      label: colorSubgroupLabels[key] ?? titleCase(key),
      rows: [...subgroupRows].sort(compareColorRows),
      renderAsRamp: rampSubgroups.has(key),
      rampPath: getRampPath(key),
    }))
    .sort((a, b) => {
      const keyA = getColorSubgroupKey(a.rows[0]);
      const keyB = getColorSubgroupKey(b.rows[0]);
      const indexA = colorSubgroupOrder.indexOf(keyA);
      const indexB = colorSubgroupOrder.indexOf(keyB);
      const rankA = indexA === -1 ? colorSubgroupOrder.length : indexA;
      const rankB = indexB === -1 ? colorSubgroupOrder.length : indexB;
      return rankA - rankB || a.label.localeCompare(b.label);
    });
};

const ColorCard = ({ row }: { row: TokenRow }) => (
  <div className="rounded-xl border border-border bg-bg-elevated p-3">
    <div
      className="mb-3 h-12 rounded-lg border border-border"
      style={{ background: toCssValue(row.resolvedValue) }}
    />
    <p className="font-mono text-xs text-text-primary break-all">{row.path}</p>
    <p className="mt-1 font-mono text-[11px] text-text-muted break-all">
      {row.webCssVar ?? formatTokenValue(row.resolvedValue)}
    </p>
  </div>
);

const ColorRamp = ({ subgroup }: { subgroup: ColorSubgroup }) => (
  <div
    aria-label={`${subgroup.rampPath ?? subgroup.label} ramp`}
    className="overflow-hidden rounded-xl border border-border bg-bg-elevated"
  >
    <div className="flex h-16">
      {subgroup.rows.map((row) => (
        <div
          key={row.path}
          className="min-w-0 flex-1"
          title={`${row.path}: ${formatTokenValue(row.resolvedValue)}`}
          style={{ background: toCssValue(row.resolvedValue) }}
        />
      ))}
    </div>
    <div className="grid gap-1 p-3 sm:grid-cols-2 lg:grid-cols-4">
      {subgroup.rows.map((row) => (
        <div key={row.path} className="min-w-0">
          <p className="font-mono text-[11px] text-text-primary break-all">
            {row.path.split(".").at(-1)}
          </p>
          <p className="font-mono text-[10px] text-text-muted break-all">
            {formatTokenValue(row.resolvedValue)}
          </p>
        </div>
      ))}
    </div>
  </div>
);

const ColorSubgroupSection = ({ subgroup }: { subgroup: ColorSubgroup }) => (
  <section className="space-y-2">
    <div className="flex items-baseline justify-between gap-3">
      <h4 className="text-xs font-semibold uppercase tracking-[0.18em] text-text-secondary">
        {subgroup.label}
      </h4>
      <span className="text-xs text-text-muted">{subgroup.rows.length} tokens</span>
    </div>
    {subgroup.renderAsRamp ? (
      <ColorRamp subgroup={subgroup} />
    ) : (
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {subgroup.rows.map((row) => (
          <ColorCard key={row.path} row={row} />
        ))}
      </div>
    )}
  </section>
);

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
            <summary className="cursor-pointer rounded-xl border border-border bg-bg-elevated/60 p-3 transition hover:bg-bg-elevated">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold uppercase tracking-[0.22em] text-text-muted">
                    {layer} ({layerRows.length})
                  </h3>
                  <p className="text-xs text-text-muted">
                    {colorLayerDescriptions[layer] ?? "Generated tokens for this source layer."}
                  </p>
                </div>
                {colorLayerCollapsedHints[layer] ? (
                  <span className="rounded-full border border-border bg-bg-base px-3 py-1 text-xs font-semibold text-text-secondary">
                    {colorLayerCollapsedHints[layer]}
                  </span>
                ) : null}
              </div>
            </summary>
            <div className="space-y-5">
              {groupColorSubgroups(layerRows).map((subgroup) => (
                <ColorSubgroupSection key={subgroup.label} subgroup={subgroup} />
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
