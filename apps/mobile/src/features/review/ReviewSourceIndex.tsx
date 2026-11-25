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
  BackHandler,
  FlatList,
  PanResponder,
  Pressable,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useFocusEffect } from "expo-router";
import { useAnimatedRef, useSharedValue } from "react-native-reanimated";
import { focusManager } from "@tanstack/react-query";
import { Library, X } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { type ReviewWorkspaceSource } from "@lumoralingo/api";
import { useReviewBrowseReadModel } from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { restoreMobileCoverLease } from "../../lib/mobileCoverWarmup";
import { playMobileHaptic } from "../../lib/mobileHaptics";
import { CachedCoverImage } from "../../components/CachedCoverImage";
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getFloatingTabBarInset } from "../../navigation/tabBarStyle";
import { resolveSourceCoverUrl } from "../sources/sourceCoverUrl";
import { rgbaToken } from "../../styles/tokens";

const alphabet = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ", "#"];
const INITIAL_PREVIEW_ROWS = 8;
const MAX_PREPARED_COVERS = 32;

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
  directory,
  selected,
  selectedInitial,
  chooser,
  onOpenChooser,
  onCloseChooser,
  onChoose,
  onChooseInitial,
  onPreview,
  onHighlight,
}: {
  category: "reading" | "podcast";
  active: boolean;
  rail: ReturnType<typeof useReviewIndexRail>;
  initials: Record<string, number>;
  matchingInitials?: Record<string, number>;
  searchPending: boolean;
  directory: ReviewWorkspaceSource[];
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
  onPreview: (active: boolean) => void;
  onHighlight?: (source: string | null) => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // A search narrows the inline rail, not the separate source chooser.
  const railInitials = matchingInitials ?? initials;
  const inlinePending = !chooser && searchPending;
  const lettersOnly =
    !chooser && (searchPending || matchingInitials !== undefined);
  const valid = alphabet.filter(
    (letter) => ((chooser ? initials : railInitials)[letter] ?? 0) > 0,
  );
  const [preview, setPreview] = useState<string | null>(null);
  const previewHasItems = preview !== null && valid.includes(preview);
  const sourcePreview =
    !chooser && !lettersOnly && previewHasItems ? preview : null;
  const emptyPreview =
    !chooser && !inlinePending && !previewHasItems ? preview : null;
  const feedbackSource = useRef(selected);
  const [hovered, setHoveredState] = useState<number | null>(null);
  const hoverRef = useRef<number | null>(null);
  const setHovered = (index: number | null) => {
    hoverRef.current = index;
    setHoveredState(index);
  };
  const [chooserInitial, setChooserInitial] = useState<string | null>(null);
  const previewRef = useRef(preview);
  previewRef.current = preview;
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
  const bucket = useMemo(
    () =>
      sourcePreview
        ? directory.filter((source) => source.index_initial === sourcePreview)
        : [],
    [directory, sourcePreview],
  );
  // The admitted directory can answer a complete letter immediately. Large or
  // not-yet-loaded buckets keep the ordinary paginated source owner below.
  const completeBucket =
    sourcePreview !== null &&
    bucket.length > 0 &&
    bucket.length === initials[sourcePreview];
  const items = useReviewBrowseReadModel({
    cache: getMobileClientCache(),
    view: "sources",
    scope: {
      category,
      initial: (chooser ? chooserInitial : sourcePreview) ?? undefined,
    },
    enabled: chooser || (sourcePreview !== null && !completeBucket),
    active,
  });
  const visibleItems = completeBucket
    ? bucket
    : !chooser && items.data.isLoading && bucket.length > 0
      ? bucket.slice(0, INITIAL_PREVIEW_ROWS)
      : items.data.items;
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
  const latest = useRef({
    valid,
    initials,
    lettersOnly,
    inlinePending,
    items: visibleItems,
    onChoose: chooseSource,
    onChooseInitial,
    selected,
  });
  latest.current = {
    valid,
    initials,
    lettersOnly,
    inlinePending,
    items: visibleItems,
    onChoose: chooseSource,
    onChooseInitial,
    selected,
  };
  useEffect(() => {
    if (!pointer.current.active) feedbackSource.current = selected;
  }, [selected, chooser]);
  const showingSources = sourcePreview !== null;
  useLayoutEffect(() => {
    // A peek at an empty letter must not dim or disable the main list.
    if (!showingSources) return;
    onPreview(true);
    return () => onPreview(false);
  }, [onPreview, showingSources]);
  const candidate = hovered === null ? undefined : visibleItems[hovered];
  useEffect(() => {
    if (!sourcePreview || !pointer.current.active) return;
    const id = candidate?.index_initial === sourcePreview ? candidate.id : null;
    onHighlight?.(id);
    if (!id || id === feedbackSource.current) return;
    feedbackSource.current = id;
    playMobileHaptic(
      "soft-selection",
      () =>
        pointer.current.active &&
        previewRef.current === sourcePreview &&
        hoverRef.current !== null &&
        latest.current.items[hoverRef.current]?.id === id,
    );
  }, [sourcePreview, candidate?.id, candidate?.index_initial, onHighlight]);
  const coverUris = useMemo(() => {
    const rowsPerInitial = new Map<string, number>();
    const uris = new Set<string>();
    // Prepare the initial preview rows, not just one cover per letter. Only use
    // this admitted directory; never fetch more pages or scan the whole library.
    for (const source of directory) {
      if (uris.size >= MAX_PREPARED_COVERS) break;
      const rows = rowsPerInitial.get(source.index_initial) ?? 0;
      if (rows >= INITIAL_PREVIEW_ROWS) continue;
      rowsPerInitial.set(source.index_initial, rows + 1);
      const uri = resolveSourceCoverUrl(source.cover_url);
      if (uri) uris.add(uri);
    }
    return [...uris];
  }, [directory]);
  useFocusEffect(
    useCallback(() => {
      if (!active) return;
      let controller: AbortController | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stop = () => {
        controller?.abort();
        clearTimeout(timer);
      };
      const start = () => {
        stop();
        if (!focusManager.isFocused() || !coverUris.length) return;
        controller = new AbortController();
        const { signal } = controller;
        const prepare = async (retryMissing = true) => {
          let nextExpiry = Infinity;
          let missing = false;
          // Serial, disk-only restoration; the shared tier still owns all leases
          // and its existing count, byte, admission and display-lifetime limits.
          for (const uri of coverUris) {
            if (signal.aborted) return;
            const expiry = await restoreMobileCoverLease(uri, signal).catch(
              () => undefined,
            );
            if (typeof expiry === "number")
              nextExpiry = Math.min(nextExpiry, expiry);
            else missing = true;
          }
          if (signal.aborted) return;
          if (missing && retryMissing) {
            // One catch-up for a busy shared restoration slot, not endless
            // polling for files that are absent from disk.
            timer = setTimeout(() => void prepare(false), 750);
          } else if (Number.isFinite(nextExpiry)) {
            // Revisit expired entries while Review stays active, without
            // extending their TTL or keeping extra view-owned file leases.
            timer = setTimeout(
              () => void prepare(),
              Math.max(1, nextExpiry - Date.now() + 1),
            );
          }
        };
        void prepare();
      };
      const unsubscribe = focusManager.subscribe(start);
      start();
      return () => {
        unsubscribe();
        stop();
      };
    }, [active, coverUris]),
  );
  const defaultHover = (letter: string | null) => {
    if (chooser) return 0;
    return letter &&
      !latest.current.lettersOnly &&
      latest.current.initials[letter] === 1
      ? 0
      : null;
  };
  const moveToLetter = (letter: string | null) => {
    offset.current = 0;
    const index = defaultHover(letter);
    setHovered(index);
    previewRef.current = letter;
    setPreview(letter);
    if (letter && index === null && latest.current.valid.includes(letter)) {
      playMobileHaptic(
        "soft-selection",
        () =>
          pointer.current.active &&
          previewRef.current === letter &&
          hoverRef.current === null,
      );
    }
    if (chooser) setChooserInitial(letter);
    list.current?.scrollToOffset({ offset: 0, animated: false });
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
    previewRef.current = null;
    setPreview(null);
  }, []);
  useFocusEffect(useCallback(() => () => cancel(), [cancel]));
  useEffect(() => {
    cancel();
  }, [
    width,
    height,
    category,
    active,
    lettersOnly,
    inlinePending,
    onPreview,
    cancel,
  ]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") cancel();
    });
    return () => sub.remove();
  }, [cancel]);
  useEffect(() => {
    if (!preview || chooser) return;
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        cancel();
        return true;
      },
    );
    return () => subscription.remove();
  }, [preview, chooser, cancel]);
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
  const letterAt = (pageY: number) => {
    if (latest.current.inlinePending) return null;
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
    // The page rail previews the actual slot. Only the source chooser
    // retains snapping to its nearest populated bucket.
    if (!chooser) return alphabet[index] ?? null;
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
        onStartShouldSetPanResponder: () =>
          !chooser && !latest.current.inlinePending,
        onMoveShouldSetPanResponder: (_event, gesture) =>
          !latest.current.inlinePending &&
          (!chooser || Math.hypot(gesture.dx, gesture.dy) >= 8),
        onPanResponderGrant(event, gesture) {
          if (latest.current.inlinePending) return;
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
          moveToLetter(letterAt(y));
        },
        onPanResponderMove(event) {
          const p = pointer.current;
          if (!p.active || latest.current.inlinePending) return;
          p.x = event.nativeEvent.pageX;
          p.y = event.nativeEvent.pageY;
          p.dragged ||= Math.hypot(p.x - p.startX, p.y - p.startY) >= 8;
          if (!p.dragged) return;
          if (p.x <= 48) {
            const letter = letterAt(p.y);
            if (letter !== previewRef.current) {
              moveToLetter(letter);
            } else {
              const index = defaultHover(letter);
              if (hoverRef.current !== index) setHovered(index);
            }
          } else if (
            !latest.current.lettersOnly &&
            previewRef.current !== null &&
            latest.current.valid.includes(previewRef.current)
          ) {
            hoverAt(p.y);
          }
        },
        onPanResponderRelease(event) {
          const p = pointer.current;
          const x = event?.nativeEvent?.pageX ?? p.x;
          const y = event?.nativeEvent?.pageY ?? p.y;
          const box = listBounds.current;
          const inPreview =
            x >= box.x &&
            x < box.x + box.width &&
            y >= box.y &&
            y < box.y + box.height;
          const inRail =
            x >= 0 &&
            x <= 48 &&
            y >= bounds.current.y &&
            y < bounds.current.y + bounds.current.height;
          const { valid, lettersOnly, items, onChoose, onChooseInitial } =
            latest.current;
          // Recheck the release slot even if the last move did not cross the
          // drag threshold. An empty letter is never an actionable target.
          const letter = !chooser && inRail ? letterAt(y) : previewRef.current;
          const canChoose =
            p.active && letter !== null && valid.includes(letter);
          const index =
            lettersOnly || letter !== previewRef.current
              ? null
              : inRail
                ? defaultHover(letter)
                : indexAt(y);
          const candidate = index === null ? undefined : items[index];
          const chosen =
            canChoose &&
            (!chooser || p.dragged) &&
            (inPreview || inRail) &&
            candidate?.index_initial === letter
              ? candidate
              : undefined;
          const chooseLetter = canChoose && !chooser && inRail;
          cancel();
          if (chosen) {
            onChoose(chosen.id, chosen.title, chosen.material_status);
            if (chooser) onCloseChooser();
          } else if (chooseLetter) {
            onChooseInitial(letter);
          }
        },
        onPanResponderTerminate: cancel,
        onPanResponderTerminationRequest: () => true,
        onShouldBlockNativeResponder: () => true,
      }),
    [cancel, onCloseChooser, chooser],
  );
  useEffect(() => {
    if (!previewHasItems || lettersOnly) return;
    let frame: number;
    let previous = 0;
    const tick = (time: number) => {
      const p = pointer.current;
      if (p.active && p.dragged && p.x > 48 && time - previous > 30) {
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
  }, [previewHasItems, lettersOnly]);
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
        initialNumToRender={INITIAL_PREVIEW_ROWS}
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
                (Boolean(preview) && index === hovered) || item.id === selected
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
            const highlighted = (preview ?? selectedInitial) === letter;
            return (
              <Text
                key={letter}
                accessibilityState={{ disabled: !enabled }}
                style={{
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
          {emptyPreview ? (
            <View
              testID="review-source-letter-preview"
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={{
                position: "absolute",
                left: 40,
                top: `${((alphabet.indexOf(emptyPreview) + 0.5) / alphabet.length) * 100}%`,
                marginTop: -14,
                width: 30,
                height: 28,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors.border.default,
                backgroundColor: colors.surface.card,
              }}
            >
              <Text
                style={{
                  color: colors.text.primary,
                  fontSize: 16,
                  fontWeight: "700",
                }}
              >
                {emptyPreview}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
      {sourcePreview ? (
        <View
          accessibilityViewIsModal
          pointerEvents="box-none"
          style={{
            position: "absolute",
            left: 40,
            top: 0,
            width: Math.min(width - 56, 300),
            height: Math.min(height * 0.6, bounds.current.height),
            zIndex: 30,
            borderRadius: 14,
            backgroundColor: colors.surface.card,
            borderWidth: 1,
            borderColor: colors.border.default,
            overflow: "hidden",
          }}
        >
          <Text
            style={{
              height: 28,
              paddingHorizontal: 12,
              fontSize: 20,
              fontWeight: "700",
              color: colors.text.primary,
            }}
          >
            {sourcePreview}
          </Text>
          {content}
        </View>
      ) : null}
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
