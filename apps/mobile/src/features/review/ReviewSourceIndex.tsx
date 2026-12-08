/** @jsxImportSource react */
// The rail uses explicit native styles; its hot glyphs need no CSS interop.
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
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Library, X } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { type ReviewWorkspaceSource } from "@lumoralingo/api";
import { useReviewBrowseReadModel } from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { playMobileHaptic } from "../../lib/mobileHaptics";
import { CachedCoverImage } from "../../components/CachedCoverImage";
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getFloatingTabBarInset } from "../../navigation/tabBarStyle";
import { resolveSourceCoverUrl } from "../sources/sourceCoverUrl";
import { rgbaToken } from "../../styles/tokens";
import { ReviewRailInput, wakeReviewRail } from "./ReviewRailInput";

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ#".split("");
function slotAt(y: number, height: number) {
  "worklet";
  return Math.max(
    0,
    Math.min(alphabet.length - 1, Math.floor((y / height) * alphabet.length)),
  );
}
const INITIAL_CHOOSER_ROWS = 8;
const RAIL_TOUCH_WIDTH = 48;

const glyphStyle = {
  minWidth: 18,
  textAlign: "center",
  fontSize: 10,
} as const;

const glyphStylesByTheme = createThemedStyles(({ colors }) => ({
  available: { color: colors.text.secondary, fontWeight: "600" },
  unavailable: {
    color: colors.text.disabled,
    fontWeight: "500",
    opacity: 0.85,
  },
  selected: { color: colors.text.primary, fontWeight: "800" },
}));
type GlyphStyles = (typeof glyphStylesByTheme)[keyof typeof glyphStylesByTheme];

// Both native typefaces are laid out once. Changing font weight on a held
// detent requires a Fabric text commit; opacity can change in the input frame.
const RailLetter = memo(function RailLetter({
  letter,
  highlighted,
  glyphs,
  paintedLetter,
  committedLetter,
}: {
  letter: string;
  highlighted: boolean;
  glyphs: GlyphStyles;
  paintedLetter: SharedValue<string | null>;
  committedLetter: SharedValue<string | null>;
}) {
  const plain = useAnimatedStyle(() => ({
    opacity: (paintedLetter.get() ?? committedLetter.get()) === letter ? 0 : 1,
  }));
  const strong = useAnimatedStyle(() => ({
    opacity: (paintedLetter.get() ?? committedLetter.get()) === letter ? 1 : 0,
  }));
  const state = { disabled: false, selected: highlighted };
  return (
    <View accessible accessibilityLabel={letter} accessibilityState={state}>
      <Animated.View style={plain}>
        <Text
          accessible={false}
          accessibilityState={state}
          style={[glyphStyle, glyphs.available]}
        >
          {letter}
        </Text>
      </Animated.View>
      <Animated.View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[
          {
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            justifyContent: "center",
          },
          strong,
        ]}
      >
        <Text style={[glyphStyle, glyphs.selected]}>{letter}</Text>
      </Animated.View>
    </View>
  );
});

export function useReviewIndexRail() {
  const ref = useAnimatedRef<View>();
  const attached = useSharedValue(false);
  const letter = useSharedValue<string | null>(null);
  const held = useSharedValue(false);
  const strip = useAnimatedRef<Animated.ScrollView>();
  const geometry = useSharedValue({ order: "", height: 0 });
  const lastOffset = useSharedValue(-1);
  const position = useCallback(
    (next: string | null) => {
      "worklet";
      const { order, height } = geometry.get();
      if (!order) {
        lastOffset.set(-1);
        return;
      }
      const offset = next === null ? 0 : (order.indexOf(next) + 1) * height;
      if (offset === lastOffset.get()) return;
      scrollTo(strip, 0, offset, false);
      lastOffset.set(offset);
    },
    [geometry, lastOffset, strip],
  );
  const paint = useCallback(
    (next: string | null) => {
      "worklet";
      position(next); // Dispatch in the touch callback, not a subsequent frame.
      letter.set(next);
    },
    [position, letter],
  );
  useAnimatedReaction(
    () => [geometry.get(), letter.get()] as const,
    ([, next]) => position(next),
  );
  const presented = useSharedValue<string | null>(null);
  useAnimatedReaction(
    () => presented.get(),
    (initial) => {
      if (!held.get() && letter.get() === initial) letter.set(null);
    },
  );
  return useMemo(
    () => ({ ref, attached, letter, held, presented, strip, geometry, paint }),
    [ref, attached, letter, held, presented, strip, geometry, paint],
  );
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
  onPreviewInitial,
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
  onPreviewInitial: (initial: string | null) => void;
  onChooseInitial: (initial: string) => void;
}) {
  const { t } = useI18n();
  const { colors, themeId } = useMobileTheme();
  const glyphs = glyphStylesByTheme[themeId];
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // A search narrows the inline rail, not the separate source chooser.
  const railInitials = matchingInitials ?? initials;
  const inlinePending = !chooser && searchPending;
  const committedLetter = useSharedValue<string | null>(
    selectedInitial ?? null,
  );
  useLayoutEffect(() => {
    committedLetter.set(chooser ? null : (selectedInitial ?? null));
  }, [chooser, committedLetter, selectedInitial]);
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
    x: 0,
    y: 0,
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
  const moveChooser = (letter: string | null) => {
    activeInitialRef.current = letter;
    setActiveInitial(letter);
    offset.current = 0;
    setHovered(0);
    setChooserInitial(letter);
    list.current?.scrollToOffset({ offset: 0, animated: false });
  };
  const publishInline = useCallback(
    (letter: string) => {
      if (!latest.current.ready || !latest.current.valid.includes(letter))
        return;
      if (!pointer.current.active) wakeReviewRail();
      pointer.current.active = true;
      activeInitialRef.current = letter;
      setActiveInitial(letter);
      onPreviewInitial(letter);
      playMobileHaptic(
        "soft-selection",
        () => pointer.current.active && activeInitialRef.current === letter,
      );
    },
    [onPreviewInitial],
  );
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
    onPreviewInitial(null);
  }, [onPreviewInitial]);
  const reset = useCallback(() => {
    rail.letter.set(null);
    rail.held.set(false);
    cancel();
  }, [rail, cancel]);
  useFocusEffect(useCallback(() => reset, [reset]));
  useLayoutEffect(reset, [
    width,
    height,
    category,
    active,
    chooser,
    inlinePending,
    reset,
  ]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") reset();
    });
    return () => sub.remove();
  }, [reset]);
  const closeChooser = () => {
    cancel();
    onCloseChooser();
  };
  useLayoutEffect(() => {
    // The category pager must not measure a detached native handle.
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
  const inLetterRail = (x: number, y: number) =>
    x >= 0 &&
    x <= RAIL_TOUCH_WIDTH &&
    y >= bounds.current.y &&
    y < bounds.current.y + bounds.current.height;
  const letterAt = (pageY: number) => {
    const index = slotAt(pageY - bounds.current.y, bounds.current.height);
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
  const finishInline = useCallback(
    (letter: string | null) => {
      const { ready, valid, onChooseInitial } = latest.current;
      cancel();
      if (letter && ready && valid.includes(letter)) onChooseInitial(letter);
    },
    [cancel],
  );
  // Own the touch on the UI thread. A JS responder would cancel this native
  // stream on grant. Only semantic detents and the final decision cross to JS.
  const railHeight = useSharedValue(0);
  const validSlots = valid.join("");
  const paintGesture = useMemo(() => {
    const hit = (x: number, y: number) => {
      "worklet";
      const h = railHeight.get();
      if (x < 0 || x > RAIL_TOUCH_WIDTH || y < 0 || y >= h) return undefined;
      const letter = alphabet[slotAt(y, h)];
      return validSlots.includes(letter) ? letter : null;
    };
    return Gesture.Pan()
      .manualActivation(true)
      .shouldCancelWhenOutside(false)
      .enabled(active && !chooser && !inlinePending)
      .maxPointers(1)
      .onTouchesDown((event, manager) => {
        const touch = event.changedTouches[0];
        if (!touch || event.numberOfTouches !== 1) {
          manager.fail();
          return;
        }
        const letter = hit(touch.x, touch.y) ?? null;
        rail.held.set(true);
        rail.paint(letter);
        manager.activate();
        if (letter) scheduleOnRN(publishInline, letter);
      })
      .onTouchesMove((event) => {
        const touch = event.changedTouches[0];
        if (!rail.held.get() || !touch) return;
        const letter = hit(touch.x, touch.y);
        if (letter && letter !== rail.letter.get()) {
          rail.paint(letter);
          scheduleOnRN(publishInline, letter);
        }
      })
      .onTouchesUp((event, manager) => {
        if (!rail.held.get()) return;
        const touch = event.changedTouches[0];
        const letter = touch ? hit(touch.x, touch.y) : undefined;
        const last =
          letter === undefined ? null : (letter ?? rail.letter.get());
        rail.held.set(false);
        rail.paint(last === rail.presented.get() ? null : last);
        scheduleOnRN(finishInline, last);
        manager.end();
      })
      .onFinalize(() => {
        if (!rail.held.get()) return;
        rail.paint(null);
        rail.held.set(false);
        scheduleOnRN(cancel);
      });
  }, [
    active,
    chooser,
    inlinePending,
    rail,
    railHeight,
    validSlots,
    publishInline,
    finishInline,
    cancel,
  ]);
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_event, gesture) =>
          latest.current.ready && Math.hypot(gesture.dx, gesture.dy) >= 8,
        onPanResponderGrant(event) {
          if (!latest.current.ready) return;
          feedbackSource.current = latest.current.selected;
          const { pageX: x, pageY: y } = event.nativeEvent;
          pointer.current = { x, y, active: true };
          moveChooser(letterAt(y));
        },
        onPanResponderMove(event) {
          const p = pointer.current;
          if (!p.active || !latest.current.ready) return;
          p.x = event.nativeEvent.pageX;
          p.y = event.nativeEvent.pageY;
          if (p.x <= RAIL_TOUCH_WIDTH) {
            const letter = letterAt(p.y);
            if (letter !== activeInitialRef.current) {
              moveChooser(letter);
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
          const { valid, ready, items, onChoose } = latest.current;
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
    [cancel, onCloseChooser],
  );
  const draggingChooser = chooser && activeInitial !== null;
  useEffect(() => {
    if (!draggingChooser) return;
    let frame: number;
    let previous = 0;
    const tick = (time: number) => {
      const p = pointer.current;
      if (p.active && p.x > RAIL_TOUCH_WIDTH && time - previous > 30) {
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
  const content = chooser && (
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
        <GestureDetector gesture={paintGesture}>
          <View
            ref={rail.ref}
            testID="review-source-alphabet"
            collapsable={false}
            onLayout={({ nativeEvent }) =>
              railHeight.set(nativeEvent.layout.height)
            }
            style={{
              flex: 1,
              justifyContent: "space-around",
              alignItems: "center",
              paddingVertical: 2,
            }}
            accessibilityLabel={t("learning:reviewWorkspace.chooseSource")}
            accessibilityState={{ busy: inlinePending }}
          >
            <ReviewRailInput held={rail.held} />
            {alphabet.map((letter) => {
              const enabled = (railInitials[letter] ?? 0) > 0;
              const highlighted =
                enabled &&
                ((chooser ? null : activeInitial) ?? selectedInitial) ===
                  letter;
              return enabled ? (
                <RailLetter
                  key={letter}
                  letter={letter}
                  highlighted={highlighted}
                  paintedLetter={rail.letter}
                  committedLetter={committedLetter}
                  glyphs={glyphs}
                />
              ) : (
                <Text
                  key={letter}
                  accessibilityState={{ disabled: true, selected: false }}
                  style={[glyphStyle, glyphs.unavailable]}
                >
                  {letter}
                </Text>
              );
            })}
          </View>
        </GestureDetector>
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
                      style={[
                        { fontSize: 11 },
                        !initials[letter]
                          ? glyphs.unavailable
                          : chooserInitial === letter
                            ? glyphs.selected
                            : glyphs.available,
                      ]}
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
