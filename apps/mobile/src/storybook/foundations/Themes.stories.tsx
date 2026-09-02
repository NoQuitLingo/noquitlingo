import { useState } from "react";
import { Text, View } from "react-native";
import { Settings } from "lucide-react-native";

import {
  Chip,
  IconButton,
  MobileTopHeader,
  SearchInput,
  SurfaceCard,
} from "../../components/ui";
import { useMobileTheme } from "../../theme";

const meta = {
  title: "Foundations/Themes",
};

export default meta;

const noop = () => undefined;

function ThemeGallery() {
  const [query, setQuery] = useState("");
  const { colors, colorScheme, surfaces, themeId } = useMobileTheme();

  return (
    <View className="gap-4">
      <SurfaceCard variant="elevated" className="overflow-hidden p-0">
        <MobileTopHeader
          title={`${themeId === "light" ? "Light" : "Dark"} theme`}
          onBack={noop}
          rightSlot={
            <IconButton
              accessibilityLabel="Theme settings"
              icon={<Settings size={16} color={colors.text.primary} />}
              onPress={noop}
            />
          }
        />
        <View className="gap-4 p-4">
          <Text className="text-text-primary text-xl font-bold">
            Continue learning
          </Text>
          <Text className="text-text-secondary text-sm leading-5">
            Production NativeWind variables and generated React Native style
            maps switch from one shared theme ID.
          </Text>
          <SearchInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search vocabulary"
          />
          <View className="flex-row flex-wrap gap-2">
            <Chip label="In progress" variant="primary" />
            <Chip label="Synced" variant="success" />
            <Chip label="Needs review" variant="dangerSoft" />
          </View>
        </View>
      </SurfaceCard>

      <SurfaceCard variant="subtle" className="gap-3">
        <Text className="text-text-primary text-base font-bold">
          Scoped semantic roles
        </Text>
        <View className="gap-2 rounded-xl border p-3" style={surfaces.input}>
          <Text className="text-text-secondary text-xs uppercase">
            Active contract
          </Text>
          <Text className="text-text-primary font-mono text-sm">
            {themeId} / {colorScheme}
          </Text>
        </View>
      </SurfaceCard>
    </View>
  );
}

export const Light = {
  parameters: { theme: "light" },
  render: () => <ThemeGallery />,
};

export const Dark = {
  parameters: { theme: "dark" },
  render: () => <ThemeGallery />,
};
