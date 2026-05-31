import { Text, View } from "react-native";

import CollocationLevelSwitch, {
  type CollocationDisplayLevel,
} from "../../components/content/CollocationLevelSwitch";
import { SurfaceCard } from "../../components/ui";

const meta = {
  title: "Components/Mobile/Collocation Level Switch",
};

export default meta;

const noop = (_level: CollocationDisplayLevel) => {};

const levels: CollocationDisplayLevel[] = ["basic", "core", "full"];

export const ExplicitStates = {
  render: () => (
    <View className="gap-4">
      {levels.map((level) => (
        <SurfaceCard key={level} variant="default" className="gap-3">
          <Text className="text-text-primary text-base font-bold capitalize">
            {level} selected
          </Text>
          <CollocationLevelSwitch value={level} onChange={noop} />
        </SurfaceCard>
      ))}
    </View>
  ),
};
