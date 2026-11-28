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
import {
  ExpoSettingsSwitch,
  SettingsActionButton,
} from "../../features/settings/ExpoSettingsControls";
import { LibraryCollectionFilter } from "../../components/library/LibraryCollectionFilter";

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

function ControlsGallery() {
  const [selection, setSelection] = useState<string | null>(null);
  const [pressCount, setPressCount] = useState(0);
  return (
    <View className="gap-4">
      <SurfaceCard className="gap-3">
        <Text className="text-text-primary text-base font-medium">
          Neutral controls
        </Text>
        <Text className="text-text-secondary">Actions: {pressCount}</Text>
        {(["primary", "secondary", "ghost", "danger"] as const).map(
          (variant) => (
            <SettingsActionButton
              key={variant}
              variant={variant}
              label={`${variant} action`}
              onPress={() => setPressCount((count) => count + 1)}
            />
          ),
        )}
        <SettingsActionButton
          variant="primary"
          label="Disabled action"
          disabled
        />
        <SettingsActionButton
          variant="primary"
          label="Loading action"
          loading
        />
      </SurfaceCard>
      <SurfaceCard className="gap-3">
        <Text className="text-text-primary text-base font-medium">
          Library collections
        </Text>
        <LibraryCollectionFilter
          activeCollectionKey={selection}
          itemCount={40}
          options={[
            { key: "graded", label: "Graded Readers", count: 32 },
            { key: "reference", label: "Reference", count: 8 },
          ]}
          onSelect={setSelection}
          resetVersion={0}
        />
      </SurfaceCard>
    </View>
  );
}

function SwitchGallery() {
  const { themeId } = useMobileTheme();
  const [on, setOn] = useState(true);
  const [off, setOff] = useState(false);
  const switches = [
    { label: "Enabled on", value: on, onValueChange: setOn },
    { label: "Enabled off", value: off, onValueChange: setOff },
    { label: "Disabled on", value: true, onValueChange: noop, disabled: true },
    {
      label: "Disabled off",
      value: false,
      onValueChange: noop,
      disabled: true,
    },
  ];

  return (
    <SurfaceCard className="gap-3">
      <Text className="text-text-primary text-base font-semibold">
        {themeId === "dark" ? "Dark" : "Light"} theme · Native switches
      </Text>
      {switches.map(({ label, ...props }) => (
        <View
          key={label}
          className="flex-row items-center justify-between gap-3"
        >
          <Text className="text-text-primary">{label}</Text>
          <ExpoSettingsSwitch label={label} {...props} />
        </View>
      ))}
      <SettingsActionButton
        label="Reset switches"
        onPress={() => {
          setOn(true);
          setOff(false);
        }}
      />
    </SurfaceCard>
  );
}

export const SwitchesLight = {
  parameters: { theme: "light" },
  render: () => <SwitchGallery />,
};

export const SwitchesDark = {
  parameters: { theme: "dark" },
  render: () => <SwitchGallery />,
};

export const ControlsLight = {
  parameters: { theme: "light" },
  render: () => <ControlsGallery />,
};

export const ControlsDark = {
  parameters: { theme: "dark" },
  render: () => <ControlsGallery />,
};

export const Light = {
  parameters: { theme: "light" },
  render: () => <ThemeGallery />,
};

export const Dark = {
  parameters: { theme: "dark" },
  render: () => <ThemeGallery />,
};
