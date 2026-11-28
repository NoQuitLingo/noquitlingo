import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  AppState,
  FlatList,
  PanResponder,
  Pressable,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useFocusEffect } from "expo-router";
import { useAnimatedRef, useSharedValue } from "react-native-reanimated";
import { Library, X } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { type ReviewWorkspaceSource } from "@lumoralingo/api";
import { useReviewBrowseReadModel } from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { playMobileHaptic } from "../../lib/mobileHaptics";
import { CachedCoverImage } from "../../components/CachedCoverImage";
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getFloatingTabBarInset } from "../../navigation/tabBarStyle";
import { resolveSourceCoverUrl } from "../sources/sourceCoverUrl";
import { rgbaToken } from "../../styles/tokens";

const alphabet = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ", "#"];
const INITIAL_CHOOSER_ROWS = 8;
const RAIL_TOUCH_WIDTH = 48;

export function useReviewIndexRail() {
  const ref = useAnimatedRef<View>();
  const attached = useSharedValue(false);
  return useMemo(() => ({ ref, attached }), [ref, attached]);
}

export const ReviewSourceIndex = memo(function ReviewSourceIndex({
  category,
  active,
  rail,
  initials,
  matchingInitials,
  searchPending,
  selected,
  selectedInitial,
  chooser,
  onOpenChooser,
  onCloseChooser,
  onChoose,
  onChooseInitial,
}: {
  category: "reading" | "podcast";
  active: boolean;
  rail: ReturnType<typeof useReviewIndexRail>;
  initials: Record<string, number>;
  matchingInitials?: Record<string, number>;
  searchPending: boolean;
  selected?: string;
  selectedInitial?: string;
  chooser: boolean;
  onOpenChooser?: () => void;
  onCloseChooser: () => void;
  onChoose: (
    id?: string,
    title?: string,
    materialStatus?: ReviewWorkspaceSource["material_status"],
  ) => void;
  onChooseInitial: (initial: string) => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // A search narrows the inline rail, not the separate source chooser.
  const railInitials = matchingInitials ?? initials;
  const inlinePending = !chooser && searchPending;
  const valid = alphabet.filter(
    (letter) => ((chooser ? initials : railInitials)[letter] ?? 0) > 0,
  );
  const [activeInitial, setActiveInitial] = useState<string | null>(null);
  // Use the gesture's last populated slot, not the last rendered state, on lift.
  const activeInitialRef = useRef<string | null>(null);
  const feedbackSource = useRef(selected);
  const [hovered, setHoveredState] = useState<number | null>(null);
  const hoverRef = useRef<number | null>(null);
  const setHovered = (index: number) => {
    hoverRef.current = index;
    setHoveredState(index);
  };
  const [chooserInitial, setChooserInitial] = useState<string | null>(null);
  const pointer = useRef({
    startX: 0,
    startY: 0,
    x: 0,
    y: 0,
    dragged: false,
    active: false,
  });
  const bounds = useRef({ y: 0, height: 1 });
  const chooserRail = useRef<View>(null);
  const listFrame = useRef<View>(null);
  const listBounds = useRef({ x: 40, y: 0, width: 0, height: 0 });
  const list = useRef<FlatList<ReviewWorkspaceSource>>(null);
  const offset = useRef(0);
  const items = useReviewBrowseReadModel({
    cache: getMobileClientCache(),
    view: "sources",
    scope: { category, initial: chooserInitial ?? undefined },
    enabled: chooser,
    active,
  });
  const visibleItems = items.data.items;
  const chooseSource = useCallback(
    (
      id?: string,
      title?: string,
      materialStatus?: ReviewWorkspaceSource["material_status"],
    ) => {
      if (id && id !== selected && id !== feedbackSource.current) {
        feedbackSource.current = id;
        playMobileHaptic("soft-selection");
      }
      onChoose(id, title, materialStatus);
    },
    [onChoose, selected],
  );
  const gestureState = {
    valid,
    ready: active && !inlinePending,
    items: visibleItems,
    onChoose: chooseSource,
    onChooseInitial,
    selected,
  };
  const latest = useRef(gestureState);
  latest.current = gestureState;
  useEffect(() => {
    if (!pointer.current.active) feedbackSource.current = selected;
  }, [selected, chooser]);
  const moveToLetter = (letter: string | null) => {
    activeInitialRef.current = letter;
    setActiveInitial(letter);
    if (chooser) {
      offset.current = 0;
      setHovered(0);
      setChooserInitial(letter);
      list.current?.scrollToOffset({ offset: 0, animated: false });
    } else if (letter) {
      playMobileHaptic(
        "soft-selection",
        () => pointer.current.active && activeInitialRef.current === letter,
      );
    }
  };
  const indexAt = (pageY: number) => {
    const index = Math.floor(
      (pageY - listBounds.current.y + offset.current) / 82,
    );
    return Math.max(0, Math.min(latest.current.items.length - 1, index));
  };
  const hoverAt = (pageY: number) => setHovered(indexAt(pageY));
  const cancel = useCallback(() => {
    pointer.current.active = false;
    activeInitialRef.current = null;
    setActiveInitial(null);
  }, []);
  useFocusEffect(useCallback(() => () => cancel(), [cancel]));
  useLayoutEffect(() => {
    cancel();
  }, [width, height, category, active, chooser, inlinePending, cancel]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") cancel();
    });
    return () => sub.remove();
  }, [cancel]);
  const closeChooser = () => {
    cancel();
    onCloseChooser();
  };
  useLayoutEffect(() => {
    // Animated refs can still return the previous native handle on detach.
    rail.attached.set(rail.ref.current !== null);
    return () => rail.attached.set(false);
  }, [rail]);
  const measureRail = useCallback(
    (node: View | null) =>
      node?.measureInWindow((_x, y, _w, measuredHeight) => {
        bounds.current = { y, height: measuredHeight };
      }),
    [],
  );
  useEffect(() => {
    // The sheet rail shares this gesture owner but has different window bounds.
    // Dismissal need not lay out the retained page rail again.
    if (!chooser) measureRail(rail.ref.current);
  }, [chooser, measureRail, rail]);
  const inLetterRail = (x: number, y: number) =>
    x >= 0 &&
    x <= RAIL_TOUCH_WIDTH &&
    y >= bounds.current.y &&
    y < bounds.current.y + bounds.current.height;
  const letterAt = (pageY: number) => {
    const index = Math.max(
      0,
      Math.min(
        alphabet.length - 1,
        Math.floor(
          ((pageY - bounds.current.y) / bounds.current.height) *
            alphabet.length,
        ),
      ),
    );
    if (!chooser) {
      const letter = alphabet[index];
      return latest.current.valid.includes(letter) ? letter : null;
    }
    // The separate chooser snaps to the nearest populated letter.
    return latest.current.valid.reduce<string | null>(
      (best, letter) =>
        !best ||
        Math.abs(alphabet.indexOf(letter) - index) <
          Math.abs(alphabet.indexOf(best) - index)
          ? letter
          : best,
      null,
    );
  };
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !chooser && latest.current.ready,
        onMoveShouldSetPanResponder: (_event, gesture) =>
          latest.current.ready &&
          (!chooser || Math.hypot(gesture.dx, gesture.dy) >= 8),
        onPanResponderGrant(event, gesture) {
          if (!latest.current.ready) return;
          feedbackSource.current = latest.current.selected;
          const { pageX: x, pageY: y } = event.nativeEvent;
          pointer.current = {
            startX: x - gesture.dx,
            startY: y - gesture.dy,
            x,
            y,
            dragged: chooser,
            active: true,
          };
          moveToLetter(chooser || inLetterRail(x, y) ? letterAt(y) : null);
        },
        onPanResponderMove(event) {
          const p = pointer.current;
          if (!p.active || !latest.current.ready) return;
          p.x = event.nativeEvent.pageX;
          p.y = event.nativeEvent.pageY;
          p.dragged ||= Math.hypot(p.x - p.startX, p.y - p.startY) >= 8;
          if (!p.dragged) return;
          if (!chooser) {
            if (!inLetterRail(p.x, p.y)) return;
            const letter = letterAt(p.y);
            // Empty slots never replace the last populated letter.
            if (letter && letter !== activeInitialRef.current) {
              moveToLetter(letter);
            }
          } else if (p.x <= RAIL_TOUCH_WIDTH) {
            const letter = letterAt(p.y);
            if (letter !== activeInitialRef.current) {
              moveToLetter(letter);
            } else if (hoverRef.current !== 0) {
              setHovered(0);
            }
          } else if (activeInitialRef.current !== null) {
            hoverAt(p.y);
          }
        },
        onPanResponderRelease(event) {
          const p = pointer.current;
          const x = event?.nativeEvent?.pageX ?? p.x;
          const y = event?.nativeEvent?.pageY ?? p.y;
          const inRail = inLetterRail(x, y);
          const { valid, ready, items, onChoose, onChooseInitial } =
            latest.current;
          if (!chooser) {
            // Check the lift point even if the last move wasn't delivered.
            // Lifting outside the rail or touching only empty slots cancels.
            const letter =
              p.active && ready && inRail
                ? (letterAt(y) ?? activeInitialRef.current)
                : null;
            cancel();
            if (letter && valid.includes(letter)) onChooseInitial(letter);
            return;
          }
          const box = listBounds.current;
          const inChooserList =
            x >= box.x &&
            x < box.x + box.width &&
            y >= box.y &&
            y < box.y + box.height;
          const letter = activeInitialRef.current;
          const candidate = items[inRail ? 0 : indexAt(y)];
          const chosen =
            p.active &&
            ready &&
            p.dragged &&
            letter &&
            valid.includes(letter) &&
            (inChooserList || inRail) &&
            candidate?.index_initial === letter
              ? candidate
              : undefined;
          cancel();
          if (chosen) {
            onChoose(chosen.id, chosen.title, chosen.material_status);
            onCloseChooser();
          }
        },
        onPanResponderTerminate: cancel,
        onPanResponderTerminationRequest: () => true,
        onShouldBlockNativeResponder: () => true,
      }),
    [cancel, onCloseChooser, chooser],
  );
  const draggingChooser = chooser && activeInitial !== null;
  useEffect(() => {
    if (!draggingChooser) return;
    let frame: number;
    let previous = 0;
    const tick = (time: number) => {
      const p = pointer.current;
      if (
        p.active &&
        p.dragged &&
        p.x > RAIL_TOUCH_WIDTH &&
        time - previous > 30
      ) {
        const box = listBounds.current;
        const bottom = box.y + box.height;
        const direction = p.y < box.y + 42 ? -1 : p.y > bottom - 42 ? 1 : 0;
        if (direction) {
          offset.current = Math.max(
            0,
            Math.min(
              Math.max(0, latest.current.items.length * 82 - box.height),
              offset.current + direction * 10,
            ),
          );
          list.current?.scrollToOffset({
            offset: offset.current,
            animated: false,
          });
          hoverAt(p.y);
        }
        previous = time;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [draggingChooser]);
  const content = (
    <View
      ref={listFrame}
      collapsable={false}
      style={{ flex: 1 }}
      onLayout={() =>
        listFrame.current?.measureInWindow((x, y, w, h) => {
          listBounds.current = { x, y, width: w, height: h };
        })
      }
    >
      <FlatList
        ref={list}
        data={visibleItems}
        keyExtractor={(item) => item.id}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={INITIAL_CHOOSER_ROWS}
        onEndReached={() => items.actions.loadMore()}
        onEndReachedThreshold={0.5}
        onScroll={(event) => {
          offset.current = event.nativeEvent.contentOffset.y;
        }}
        renderItem={({ item, index }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              item.material_status === "unresolved"
                ? t("learning:reviewWorkspace.unresolvedTitle")
                : item.title
            }
            accessibilityState={{ selected: item.id === selected }}
            onPress={() => {
              chooseSource(item.id, item.title, item.material_status);
              onCloseChooser();
              cancel();
            }}
            style={{
              height: 82,
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
              paddingHorizontal: 12,
              borderRadius: 10,
              backgroundColor:
                (draggingChooser && index === hovered) || item.id === selected
                  ? rgbaToken(colors.action.primaryBgRgb, 0.12)
                  : colors.surface.card,
            }}
          >
            {item.cover_url ? (
              <CachedCoverImage
                source={{ uri: resolveSourceCoverUrl(item.cover_url) }}
                style={{
                  width: 44,
                  height: category === "reading" ? 62 : 44,
                  borderRadius: 4,
                }}
                contentFit="cover"
              />
            ) : (
              <View
                style={{
                  width: 44,
                  height: 62,
                  backgroundColor: colors.surface.raised,
                }}
              />
            )}
            <Text
              numberOfLines={3}
              style={{ flex: 1, color: colors.text.primary, fontSize: 13 }}
            >
              {item.material_status === "unresolved"
                ? t("learning:reviewWorkspace.unresolvedTitle")
                : item.title}
            </Text>
          </Pressable>
        )}
        ListEmptyComponent={
          items.data.isLoading ? (
            <ActivityIndicator
              color={colors.text.primary}
              style={{ padding: 16 }}
            />
          ) : (
            <Text style={{ padding: 16, color: colors.text.secondary }}>
              {t(
                items.data.error
                  ? "learning:reviewHub.unavailableMessage"
                  : "learning:reviewWorkspace.empty",
              )}
            </Text>
          )
        }
        ListFooterComponent={
          items.data.error ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => void items.actions.refresh()}
              style={{ padding: 16 }}
            >
              <Text style={{ color: colors.text.primary }}>
                {t("common:actions.retry")}
              </Text>
            </Pressable>
          ) : null
        }
      />
    </View>
  );
  return (
    <>
      <View
        pointerEvents="box-none"
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: getFloatingTabBarInset(insets.bottom) + 12,
          width: 36,
          zIndex: 20,
          gap: 6,
        }}
      >
        {/* Keep the chooser visible and outside the measured letter rail. */}
        <Pressable
          accessible
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={t("learning:reviewWorkspace.chooseSource")}
          accessibilityState={{
            disabled: !onOpenChooser,
            expanded: chooser,
            selected: Boolean(selected || selectedInitial),
          }}
          disabled={!onOpenChooser}
          onPress={onOpenChooser}
          style={{
            height: 32,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Library
            size={16}
            color={
              !onOpenChooser
                ? colors.text.muted
                : selected || selectedInitial
                  ? colors.action.primaryBg
                  : colors.text.secondary
            }
          />
        </Pressable>
        <View
          ref={rail.ref}
          testID="review-source-alphabet"
          collapsable={false}
          onLayout={() => {
            if (!chooser) measureRail(rail.ref.current);
          }}
          {...pan.panHandlers}
          style={{
            flex: 1,
            justifyContent: "space-around",
            alignItems: "center",
            paddingVertical: 2,
          }}
          accessibilityLabel={t("learning:reviewWorkspace.chooseSource")}
          accessibilityState={{ busy: inlinePending }}
        >
          {alphabet.map((letter) => {
            const enabled = (railInitials[letter] ?? 0) > 0;
            const highlighted =
              enabled &&
              ((chooser ? null : activeInitial) ?? selectedInitial) === letter;
            return (
              <Text
                key={letter}
                accessibilityState={{
                  disabled: !enabled,
                  selected: highlighted,
                }}
                style={{
                  minWidth: 18,
                  textAlign: "center",
                  borderRadius: 6,
                  backgroundColor: highlighted
                    ? rgbaToken(colors.action.primaryBgRgb, 0.12)
                    : "transparent",
                  fontSize: 10,
                  fontWeight: highlighted ? "800" : "500",
                  color: !enabled
                    ? colors.text.muted
                    : highlighted
                      ? colors.action.primaryBg
                      : colors.text.secondary,
                  opacity: enabled ? 1 : 0.75,
                }}
              >
                {letter}
              </Text>
            );
          })}
        </View>
      </View>
      {chooser ? (
        <NativeBottomSheet
          visible
          onDismiss={closeChooser}
          snapPoints={["65%", "100%"]}
        >
          <View style={{ flex: 1, paddingBottom: Math.max(insets.bottom, 16) }}>
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <Text
                style={{
                  padding: 16,
                  flex: 1,
                  fontSize: 18,
                  fontWeight: "600",
                  color: colors.text.primary,
                }}
              >
                {t("learning:reviewWorkspace.chooseSource")}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("common:actions.close")}
                onPress={closeChooser}
                style={{ padding: 12, marginRight: 4 }}
              >
                <X size={22} color={colors.text.secondary} />
              </Pressable>
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                onChoose();
                closeChooser();
              }}
              style={{ paddingHorizontal: 16, paddingVertical: 12 }}
            >
              <Text style={{ color: colors.text.primary }}>
                {t("learning:reviewWorkspace.allSources")}
              </Text>
            </Pressable>
            <View style={{ flex: 1, flexDirection: "row" }}>
              <View
                ref={chooserRail}
                collapsable={false}
                onLayout={() => measureRail(chooserRail.current)}
                {...pan.panHandlers}
                style={{
                  width: 36,
                  justifyContent: "space-around",
                  alignItems: "center",
                }}
              >
                {alphabet.map((letter) => (
                  <Pressable
                    key={letter}
                    accessibilityRole="button"
                    accessibilityLabel={letter}
                    accessibilityState={{
                      disabled: !initials[letter],
                      selected: chooserInitial === letter,
                    }}
                    disabled={!initials[letter]}
                    onPress={() => {
                      setChooserInitial(letter);
                      offset.current = 0;
                      list.current?.scrollToOffset({
                        offset: 0,
                        animated: false,
                      });
                    }}
                    style={{
                      width: 36,
                      flex: 1,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 11,
                        fontWeight: chooserInitial === letter ? "800" : "500",
                        color: colors.text.secondary,
                        opacity: initials[letter] ? 1 : 0.3,
                      }}
                    >
                      {letter}
                    </Text>
                  </Pressable>
                ))}
              </View>
              {content}
            </View>
          </View>
        </NativeBottomSheet>
      ) : null}
    </>
  );
});
