import { Text, View } from "react-native";

import { SurfaceCard } from "../../components/ui";

const meta = {
  title: "Foundations/Typography",
};

export default meta;

export const TypeSystem = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="elevated" className="gap-3">
        <Text className="text-text-muted text-xs font-mono uppercase">
          Serif reading hierarchy
        </Text>
        <Text className="text-text-primary text-3xl font-serif font-bold leading-10">
          Read deeply, then practice deliberately
        </Text>
        <Text className="text-text-secondary text-base font-serif leading-7">
          Native learning surfaces use the same generated token wrappers as the
          app, so stories reveal real component behavior.
        </Text>
      </SurfaceCard>
      <SurfaceCard variant="default" className="gap-3">
        <Text className="text-text-primary text-lg font-bold">
          Interface Text
        </Text>
        <Text className="text-text-secondary text-sm leading-6">
          Sans text carries controls, settings, and navigation labels.
        </Text>
        <Text className="text-text-muted text-xs font-mono uppercase tracking-widest">
          Mono metadata / CEFR B2 / 18 min
        </Text>
      </SurfaceCard>
    </View>
  ),
};
