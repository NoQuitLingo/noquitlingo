import { Text, View } from "react-native";

import { SurfaceCard } from "../../components/ui";
import { radiusTokens, spacingTokens } from "../../styles/tokens";
import { useMobileTheme } from "../../theme";

const meta = {
  title: "Foundations/Tokens",
};

export default meta;

function ColorsGallery() {
  const { colors } = useMobileTheme();
  const colorGroups = [
    ["Text", colors.text],
    ["Surface", colors.surface],
    ["Border", colors.border],
    ["Action", colors.action],
    ["Status", colors.status],
    ["Learning", colors.learning],
    ["Overlay", colors.overlay],
    ["Focus", colors.focus],
    ["Data", colors.data],
    ["Category", colors.category],
  ] as const;

  return (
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
  );
}

function DimensionsAndStatusGallery() {
  const { statusStyles, surfaces } = useMobileTheme();

  return (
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
                style={[surfaces.elevatedCard, { borderRadius: value }]}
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
              <Text
                className="font-mono text-xs"
                style={{ color: style.textColor }}
              >
                {name}
              </Text>
            </View>
          ))}
        </View>
      </SurfaceCard>
    </View>
  );
}

function SurfacesAndShadowsGallery() {
  const { shadows, surfaces } = useMobileTheme();

  return (
    <View className="gap-4">
      <SurfaceCard variant="default" className="gap-3">
        <Text className="text-text-primary text-base font-bold">
          Generated Surface Styles
        </Text>
        <View className="gap-3">
          {Object.entries(surfaces).map(([name, style]) => (
            <View key={name} className="rounded-xl p-3" style={style}>
              <Text className="text-text-primary text-xs font-mono">
                {name}
              </Text>
            </View>
          ))}
        </View>
      </SurfaceCard>
      <SurfaceCard variant="elevated" className="gap-3">
        <Text className="text-text-primary text-base font-bold">
          Generated Shadow Tokens
        </Text>
        <View className="gap-3">
          {Object.entries(shadows).map(([name, value]) => (
            <View
              key={name}
              className="rounded-xl bg-surface-raised p-3"
              style={value}
            >
              <Text className="text-text-primary text-xs font-mono">
                {name}
              </Text>
            </View>
          ))}
        </View>
      </SurfaceCard>
    </View>
  );
}

export const Colors = {
  render: () => <ColorsGallery />,
};

export const DimensionsAndStatus = {
  render: () => <DimensionsAndStatusGallery />,
};

export const SurfacesAndShadows = {
  render: () => <SurfacesAndShadowsGallery />,
};
