import { useState } from "react";
import { Text, View } from "react-native";
import { Bookmark, Check, Settings, Volume2 } from "lucide-react-native";

import {
  BottomSafeActionBar,
  IconButton,
  MobileTopHeader,
  SearchInput,
  SurfaceCard,
} from "../../components/ui";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const meta = {
  title: "Components/Mobile/Controls",
};

export default meta;

const noop = () => undefined;

function SearchInputFixture() {
  const [value, setValue] = useState("collocation");

  return (
    <SearchInput
      value={value}
      onChangeText={setValue}
      placeholder="Search vocabulary"
    />
  );
}

function ControlsGalleryStory() {
  const { colors, surfaces } = useMobileTheme();

  return (
    <View className="gap-4">
      <SurfaceCard variant="elevated" className="gap-4">
        <MobileTopHeader
          title="Intensive Reading"
          onBack={noop}
          rightSlot={
            <IconButton
              accessibilityLabel="Open settings"
              icon={<Settings size={16} color={colors.text.primary} />}
              onPress={noop}
            />
          }
        />
        <SearchInputFixture />
        <View className="flex-row gap-2">
          <IconButton
            accessibilityLabel="Play pronunciation"
            icon={<Volume2 size={16} color={colors.text.primary} />}
            onPress={noop}
          />
          <IconButton
            accessibilityLabel="Save bookmark"
            icon={<Bookmark size={16} color={colors.text.primary} />}
            onPress={noop}
          />
          <IconButton
            accessibilityLabel="Mark complete"
            icon={<Check size={16} color={colors.text.primary} />}
            onPress={noop}
            disabled
          />
        </View>
      </SurfaceCard>
      <View
        className="relative h-56 overflow-hidden rounded-2xl"
        style={surfaces.card}
      >
        <View className="p-4">
          <Text className="text-text-primary text-lg font-bold">
            BottomSafeActionBar
          </Text>
          <Text className="mt-2 text-text-secondary text-sm leading-5">
            The real bottom action bar stays above the device safe area.
          </Text>
        </View>
        <BottomSafeActionBar>
          <View className="flex-row justify-end gap-2">
            <IconButton
              accessibilityLabel="Save bookmark"
              icon={<Bookmark size={16} color={colors.text.primary} />}
              onPress={noop}
            />
            <IconButton
              accessibilityLabel="Mark complete"
              icon={<Check size={16} color={colors.text.primary} />}
              onPress={noop}
            />
          </View>
        </BottomSafeActionBar>
      </View>
    </View>
  );
}

export const ControlsGallery = {
  render: () => <ControlsGalleryStory />,
};
