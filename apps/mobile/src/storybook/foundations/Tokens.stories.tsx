import { Text, View } from "react-native";
import { shadowTokens } from "@lumoralingo/ui-tokens/generated/rn/shadows";

import { colorTokens, radiusTokens, spacingTokens } from "../../styles/tokens";
import { surfaceStyles } from "../../styles/surfaces";
import { statusStyles } from "../../styles/status";
import { SurfaceCard } from "../../components/ui";

const meta = {
  title: "Foundations/Tokens",
};

export default meta;

const colorGroups = [
  ["Text", colorTokens.text],
  ["Surface", colorTokens.surface],
  ["Border", colorTokens.border],
  ["Action", colorTokens.action],
  ["Status", colorTokens.status],
  ["Learning", colorTokens.learning],
  ["Overlay", colorTokens.overlay],
  ["Focus", colorTokens.focus],
  ["Data", colorTokens.data],
  ["Category", colorTokens.category],
] as const;

export const Colors = {
  render: () => (
    <View className="gap-4">
      {colorGroups.map(([label, group]) => (
        <SurfaceCard key={label} variant="elevated" className="gap-3">
          <Text className="text-text-primary text-base font-bold">{label}</Text>
          <View className="flex-row flex-wrap gap-3">
            {Object.entries(group).map(([name, value]) => (
              <View key={name} className="w-[92px]">
                <View
                  className="h-12 rounded-xl"
                  style={{ backgroundColor: value }}
                />
                <Text className="mt-1 text-text-primary text-[10px] font-mono">
                  {name}
                </Text>
              </View>
            ))}
          </View>
        </SurfaceCard>
      ))}
    </View>
  ),
};

export const DimensionsAndStatus = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="default" className="gap-3">
        <Text className="text-text-primary text-base font-bold">
          Spacing Tokens
        </Text>
        {Object.entries(spacingTokens).map(([name, value]) => (
          <View key={name} className="flex-row items-center gap-3">
            <Text className="w-20 text-text-muted text-[10px] font-mono">
              {name}
            </Text>
            <View
              className="h-3 rounded-full bg-action-primary-bg"
              style={{ width: value }}
            />
            <Text className="text-text-secondary text-[10px] font-mono">
              {value}
            </Text>
          </View>
        ))}
      </SurfaceCard>
      <SurfaceCard variant="subtle" className="gap-3">
        <Text className="text-text-primary text-base font-bold">
          Radius And Status
        </Text>
        <View className="flex-row flex-wrap gap-3">
          {Object.entries(radiusTokens).map(([name, value]) => (
            <View key={name} className="items-center gap-1">
              <View
                className="h-14 w-14 bg-surface-raised"
                style={[surfaceStyles.elevatedCard, { borderRadius: value }]}
              />
              <Text className="text-text-muted text-[10px] font-mono">
                {name}
              </Text>
            </View>
          ))}
        </View>
        <View className="gap-2">
          {Object.entries(statusStyles).map(([name, style]) => (
            <View
              key={name}
              className="rounded-xl px-3 py-2"
              style={{ backgroundColor: style.backgroundColor }}
            >
              <Text className="font-mono text-xs" style={{ color: style.textColor }}>
                {name}
              </Text>
            </View>
          ))}
        </View>
      </SurfaceCard>
    </View>
  ),
};

export const SurfacesAndShadows = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="default" className="gap-3">
        <Text className="text-text-primary text-base font-bold">
          Generated Surface Styles
        </Text>
        <View className="gap-3">
          {Object.entries(surfaceStyles).map(([name, style]) => (
            <View key={name} className="rounded-xl p-3" style={style}>
              <Text className="text-text-primary text-xs font-mono">{name}</Text>
            </View>
          ))}
        </View>
      </SurfaceCard>
      <SurfaceCard variant="elevated" className="gap-3">
        <Text className="text-text-primary text-base font-bold">
          Generated Shadow Tokens
        </Text>
        <View className="gap-3">
          {Object.entries(shadowTokens).map(([name, value]) => (
            <View
              key={name}
              className="rounded-xl bg-surface-raised p-3"
              style={value as object}
            >
              <Text className="text-text-primary text-xs font-mono">{name}</Text>
            </View>
          ))}
        </View>
      </SurfaceCard>
    </View>
  ),
};
