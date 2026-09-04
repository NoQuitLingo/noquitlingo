import { Text, View } from "react-native";

import { Chip, SafeScreen, SurfaceCard } from "../../components/ui";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const meta = {
  title: "Components/Mobile/Surfaces",
};

export default meta;

const variants = [
  "default",
  "elevated",
  "subtle",
  "glass",
  "softGlass",
] as const;
const chipVariants = [
  "neutral",
  "primary",
  "success",
  "danger",
  "dangerSoft",
] as const;

export const SurfaceCards = {
  render: () => (
    <View className="gap-4">
      {variants.map((variant) => (
        <SurfaceCard key={variant} variant={variant} className="gap-2">
          <Text className="text-text-primary text-base font-bold">
            {variant} surface
          </Text>
          <Text className="text-text-secondary text-sm leading-5">
            Real SurfaceCard variant backed by generated RN token styles.
          </Text>
        </SurfaceCard>
      ))}
    </View>
  ),
};

function SafeAreaAndStatusStory() {
  const { surfaces } = useMobileTheme();

  return (
    <View className="gap-4">
      <View className="h-48 overflow-hidden rounded-2xl" style={surfaces.card}>
        <SafeScreen className="p-4">
          <Text className="text-text-primary text-lg font-bold">
            SafeScreen
          </Text>
          <Text className="mt-2 text-text-secondary text-sm leading-5">
            The story uses the real safe-area wrapper inside the Storybook
            SafeAreaProvider decorator.
          </Text>
        </SafeScreen>
      </View>
      <SurfaceCard variant="default" className="gap-3">
        <Text className="text-text-primary text-base font-bold">Chips</Text>
        <View className="flex-row flex-wrap gap-2">
          {chipVariants.map((variant) => (
            <Chip key={variant} label={variant} variant={variant} />
          ))}
        </View>
      </SurfaceCard>
    </View>
  );
}

export const SafeAreaAndStatus = {
  render: () => <SafeAreaAndStatusStory />,
};
