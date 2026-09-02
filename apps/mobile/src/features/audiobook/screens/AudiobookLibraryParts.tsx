import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { BookOpen, Headphones } from "lucide-react-native";
import type { AudiobookLibraryItem } from "@lumoralingo/api";

import { rgbaToken } from "../../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

type AudiobookLibraryContentProps = {
  books: AudiobookLibraryItem[];
  onOpenBook: (bookId: string) => void;
};

export function AudiobookLibraryLoadingState() {
  const { surfaces, colors } = useMobileTheme();
  return (
    <View
      className="flex-1 justify-center items-center bg-surface-canvas"
      style={surfaces.page}
    >
      <ActivityIndicator color={colors.text.primary} size="large" />
    </View>
  );
}

export function AudiobookLibraryErrorState() {
  const { surfaces } = useMobileTheme();
  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      <View className="flex-1 justify-center items-center px-6">
        <Text className="text-action-destructive-bg text-center font-bold mb-2">
          Failed to load audiobooks
        </Text>
        <Text className="text-text-muted text-center text-sm">
          Please check server connection and try again.
        </Text>
      </View>
    </SafeAreaView>
  );
}

export function AudiobookLibraryContent({
  books,
  onOpenBook,
}: AudiobookLibraryContentProps) {
  const { surfaces } = useMobileTheme();
  const themedAudiobookLibraryStyles = useThemedStyles(audiobookLibraryStyles);
  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      <View className="flex-1 px-4 pt-4">
        <Text className="text-text-primary text-2xl font-bold font-serif mb-6">
          Audiobooks
        </Text>

        <FlatList
          data={books}
          keyExtractor={(item) => item.id}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={themedAudiobookLibraryStyles.listContent}
          renderItem={({ item }: { item: AudiobookLibraryItem }) => (
            <AudiobookLibraryCard
              item={item}
              onPress={() => onOpenBook(item.id)}
            />
          )}
          ListEmptyComponent={<AudiobookLibraryEmptyState />}
        />
      </View>
    </SafeAreaView>
  );
}

export function AudiobookLibraryCard({
  item,
  onPress,
}: {
  item: AudiobookLibraryItem;
  onPress: () => void;
}) {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const themedAudiobookLibraryStyles = useThemedStyles(audiobookLibraryStyles);
  return (
    <Pressable
      className="bg-surface-card p-4 rounded-xl border border-border-default mb-3"
      style={[
        nativeWindFallbacks.borderDefault,
        themedAudiobookLibraryStyles.card,
      ]}
      onPress={onPress}
    >
      <View className="flex-row items-start">
        <View
          className="w-12 h-12 rounded-xl items-center justify-center mr-3"
          style={themedAudiobookLibraryStyles.iconTile}
        >
          <Headphones size={20} color={colors.text.primary} />
        </View>
        <View className="flex-1">
          <Text
            className="text-text-primary text-base font-bold"
            numberOfLines={2}
          >
            {item.title}
          </Text>
          {!!item.author && (
            <Text className="text-text-muted text-xs mt-1">
              by {item.author}
            </Text>
          )}
          <View className="flex-row mt-2">
            {!!item.has_subtitles && (
              <View
                className="px-2 py-1 rounded-full mr-2"
                style={themedAudiobookLibraryStyles.subtitleBadge}
              >
                <Text className="text-action-info-bg text-[10px] font-bold">
                  SUBTITLES
                </Text>
              </View>
            )}
            {(item.track_count || 0) > 1 && (
              <View
                className="px-2 py-1 rounded-full"
                style={themedAudiobookLibraryStyles.trackBadge}
              >
                <Text className="text-action-primary-bg text-[10px] font-bold">
                  {item.track_count} TRACKS
                </Text>
              </View>
            )}
          </View>
        </View>
      </View>
    </Pressable>
  );
}

export function AudiobookLibraryEmptyState() {
  const { colors } = useMobileTheme();
  return (
    <View className="items-center py-20">
      <BookOpen size={48} color={colors.text.muted} />
      <Text className="text-text-muted mt-4">No audiobooks found</Text>
    </View>
  );
}

const audiobookLibraryStyles = createThemedStyles(({ colors }) => ({
  card: {
    backgroundColor: colors.surface.card,
  },
  iconTile: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.15),
  },
  listContent: {
    paddingBottom: 110,
  },
  subtitleBadge: {
    backgroundColor: rgbaToken(colors.action.infoBgRgb, 0.2),
  },
  trackBadge: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.2),
  },
}));
