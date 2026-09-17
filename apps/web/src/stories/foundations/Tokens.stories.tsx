import type { Meta, StoryObj } from "@storybook/react-vite";
import tokenRows from "@lumoralingo/ui-tokens/generated/docs/tokens.table.json";

import type { ThemeId } from "@lumoralingo/shared/theme";

import { useWebTheme } from "../../theme";
import { StorySection } from "../storybook-layout";

type TokenRow = {
  name: string;
  path: string;
  layer: string;
  type: string;
  resolvedValue: TokenValue;
  resolvedValues?: Partial<Record<ThemeId, TokenValue>>;
  webValuesByTheme?: Partial<Record<ThemeId, TokenValue>>;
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
const primitiveColorRows = colorRows.filter((row) => row.layer === "primitive");
const semanticColorRows = colorRows.filter((row) => row.layer === "semantic");
const componentColorRows = colorRows.filter((row) => row.layer === "component");
const designerColorRows = [
  ...primitiveColorRows,
  ...semanticColorRows,
  ...componentColorRows,
];

const groupByLayer = (items: TokenRow[]) =>
  items.reduce<Record<string, TokenRow[]>>((groups, row) => {
    const key = row.layer || "unknown";
    groups[key] = groups[key] || [];
    groups[key].push(row);
    return groups;
  }, {});

const colorLayerOrder = ["primitive", "semantic", "component", "engineering"];
const getOrderedColorGroups = (items: TokenRow[]) =>
  Object.entries(groupByLayer(items)).sort(([layerA], [layerB]) => {
    const indexA = colorLayerOrder.indexOf(layerA);
    const indexB = colorLayerOrder.indexOf(layerB);
    const rankA = indexA === -1 ? colorLayerOrder.length : indexA;
    const rankB = indexB === -1 ? colorLayerOrder.length : indexB;
    return rankA - rankB || layerA.localeCompare(layerB);
  });

const colorLayerDescriptions: Record<string, string> = {
  primitive: "Base palette values used only as token inputs.",
  semantic: "Product-facing color roles consumed by Web and Mobile UI.",
  component: "Reusable component color decisions built from semantic roles.",
};

const titleCase = (value: string) =>
  value
    .split(/[-.]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

const getColorSubgroupKey = (row: TokenRow) => {
  const parts = row.path.split(".");
  if (parts[0] === "color" && ["brand", "hue", "alpha"].includes(parts[1])) {
    return `${parts[1]}.${parts[2] ?? "other"}`;
  }
  if (parts[0] === "color") {
    return parts[1] ?? "other";
  }
  if (parts[0] === "component") {
    return `component.${parts[1] ?? "component"}`;
  }
  if (parts[0] === "engineering" && parts[1] === "rn") {
    return `engineering.rn.${parts[2] ?? "other"}`;
  }
  if (parts[0] === "engineering") {
    return `engineering.${parts[1] ?? "other"}`;
  }
  return parts[0] ?? "other";
};

const colorSubgroupOrder = [
  "core",
  "neutral",
  "brand.primary",
  "brand.secondary",
  "hue.blue",
  "hue.cyan",
  "hue.green",
  "hue.yellow",
  "hue.orange",
  "hue.red",
  "hue.purple",
  "hue.pink",
  "alpha.white",
  "alpha.black",
  "text",
  "surface",
  "border",
  "action",
  "status",
  "focus",
  "overlay",
  "learning",
  "data",
  "category",
  "component.button",
  "component.card",
  "component.input",
  "component.badge",
  "component.reader",
  "component.podcast",
  "component.review",
  "component.transcript",
  "engineering.nativeWindFallbacks",
  "engineering.rn.surfaceStyles",
  "engineering.rn.statusStyles",
];

const colorSubgroupLabels: Record<string, string> = {
  core: "Core",
  neutral: "Neutral Ramp",
  "brand.primary": "Brand Primary Ramp",
  "brand.secondary": "Brand Secondary Ramp",
  "hue.blue": "Blue Ramp",
  "hue.cyan": "Cyan Ramp",
  "hue.green": "Green Ramp",
  "hue.yellow": "Yellow Ramp",
  "hue.orange": "Orange Ramp",
  "hue.red": "Red Ramp",
  "hue.purple": "Purple Ramp",
  "hue.pink": "Pink Ramp",
  "alpha.white": "White Alpha",
  "alpha.black": "Black Alpha",
  text: "Text",
  surface: "Surface",
  border: "Border",
  action: "Action",
  status: "Status",
  focus: "Focus",
  overlay: "Overlay",
  learning: "Learning",
  data: "Data",
  category: "Category",
  "component.button": "Component Buttons",
  "component.card": "Component Cards",
  "component.input": "Component Inputs",
  "component.badge": "Component Badges",
  "component.reader": "Component Reader",
  "component.podcast": "Component Podcast",
  "component.review": "Component Review",
  "component.transcript": "Component Transcript",
  "engineering.nativeWindFallbacks": "NativeWind Fallbacks",
  "engineering.rn.surfaceStyles": "RN Surface Styles",
  "engineering.rn.statusStyles": "RN Status Styles",
};

const rampSubgroups = new Set([
  "neutral",
  "brand.primary",
  "brand.secondary",
  "hue.blue",
  "hue.cyan",
  "hue.green",
  "hue.yellow",
  "hue.orange",
  "hue.red",
  "hue.purple",
  "hue.pink",
]);

const getRampPath = (subgroupKey: string) => {
  if (subgroupKey === "neutral") return "color.neutral";
  if (subgroupKey.startsWith("brand.")) return `color.${subgroupKey}`;
  if (subgroupKey.startsWith("hue.")) return `color.${subgroupKey}`;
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

const getThemeValue = (row: TokenRow, themeId: ThemeId) =>
  row.webValuesByTheme?.[themeId] ??
  row.resolvedValues?.[themeId] ??
  row.resolvedValue;

const ColorCard = ({ row }: { row: TokenRow }) => {
  const { themeId } = useWebTheme();
  const value = getThemeValue(row, themeId);

  return (
    <div className="rounded-xl border border-border bg-surface-raised p-3">
      <div
        className="mb-3 h-12 rounded-lg border border-border"
        style={{ background: toCssValue(value) }}
      />
      <p className="font-mono text-xs text-text-primary break-all">
        {row.path}
      </p>
      <p className="mt-1 font-mono text-[11px] text-text-muted break-all">
        {row.webCssVar ?? formatTokenValue(value)}
      </p>
    </div>
  );
};

const ColorRamp = ({ subgroup }: { subgroup: ColorSubgroup }) => {
  const { themeId } = useWebTheme();

  return (
    <div
      aria-label={`${subgroup.rampPath ?? subgroup.label} ramp`}
      className="overflow-hidden rounded-xl border border-border bg-surface-raised"
    >
      <div className="flex h-16">
        {subgroup.rows.map((row) => {
          const value = getThemeValue(row, themeId);
          return (
            <div
              key={row.path}
              className="min-w-0 flex-1"
              title={`${row.path}: ${formatTokenValue(value)}`}
              style={{ background: toCssValue(value) }}
            />
          );
        })}
      </div>
      <div className="grid gap-1 p-3 sm:grid-cols-2 lg:grid-cols-4">
        {subgroup.rows.map((row) => (
          <div key={row.path} className="min-w-0">
            <p className="font-mono text-[11px] text-text-primary break-all">
              {row.path.split(".").at(-1)}
            </p>
            <p className="font-mono text-[10px] text-text-muted break-all">
              {formatTokenValue(getThemeValue(row, themeId))}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
};

const ColorSubgroupSection = ({ subgroup }: { subgroup: ColorSubgroup }) => (
  <section className="space-y-2">
    <div className="flex items-baseline justify-between gap-3">
      <h4 className="text-xs font-semibold uppercase tracking-[0.18em] text-text-secondary">
        {subgroup.label}
      </h4>
      <span className="text-xs text-text-muted">
        {subgroup.rows.length} tokens
      </span>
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

const ColorLayerSections = ({ items }: { items: TokenRow[] }) => (
  <div className="space-y-6">
    {getOrderedColorGroups(items).map(([layer, layerRows]) => (
      <details key={layer} className="space-y-3" open>
        <summary className="cursor-pointer rounded-xl border border-border bg-surface-raised/60 p-3 transition hover:bg-surface-raisedHover">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold uppercase tracking-[0.22em] text-text-muted">
              {layer} ({layerRows.length})
            </h3>
            <p className="text-xs text-text-muted">
              {colorLayerDescriptions[layer] ??
                "Generated tokens for this source layer."}
            </p>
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
);

const meta = {
  title: "Foundations/Tokens",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const ColorOverview: Story = {
  name: "Color Overview",
  render: () => (
    <StorySection
      title="Color Overview"
      description={`${semanticColorRows.length} designer-facing semantic decisions, ${primitiveColorRows.length} primitive reference colors, and ${componentColorRows.length} developer-facing component colors. Product UI consumes semantic/component roles, not primitive ramps.`}
    >
      <ColorLayerSections items={designerColorRows} />
    </StorySection>
  ),
};

export const PrimitivePalette: Story = {
  name: "Primitive Palette",
  render: () => (
    <StorySection
      title="Primitive Palette"
      description="Raw core, neutral, brand, hue, and alpha ingredients. Product UI should not consume these directly."
    >
      <ColorLayerSections items={primitiveColorRows} />
    </StorySection>
  ),
};

export const SemanticColors: Story = {
  name: "Semantic Colors",
  render: () => (
    <StorySection
      title="Semantic Colors"
      description="Product-facing color roles consumed by Web and Mobile UI."
    >
      <ColorLayerSections items={semanticColorRows} />
    </StorySection>
  ),
};

export const ComponentColors: Story = {
  name: "Component Colors",
  render: () => (
    <StorySection
      title="Component Colors"
      description="Reusable component decisions built from semantic roles."
    >
      <ColorLayerSections items={componentColorRows} />
    </StorySection>
  ),
};
