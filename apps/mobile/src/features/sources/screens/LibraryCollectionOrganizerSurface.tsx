import { useI18n } from "@lumoralingo/i18n/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type {
  LibraryCollectionAIBook,
  LibraryCollectionAIPendingPreviewResponse,
  LibraryCollectionAIPreviewQuality,
  LibraryCollectionAIPreviewResponse,
} from "@lumoralingo/api";
import {
  libraryCollectionOrganizerExamples,
  pendingItemIdsFromPreview,
} from "@lumoralingo/shared";
import {
  ChevronDown,
  ChevronUp,
  Info,
  Send,
  Settings,
  WandSparkles,
  X,
} from "lucide-react-native";

import type { NativeBottomSheetProps } from "../../../components/ui/NativeBottomSheet.types";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import {
  AI_ICON_SHEEN_WIDTH,
  organizerStyles,
} from "./LibraryCollectionOrganizer.styles";
import { LibraryCollectionOrganizerSheet } from "./LibraryCollectionOrganizerSheet";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";

const INSTRUCTION_MAX_LENGTH = 1000;
const AI_ICON_SHEEN_START_X = -AI_ICON_SHEEN_WIDTH;

export type LibraryCollectionOrganizerError = {
  message: string;
  openSettings: boolean;
};

export type LibraryCollectionOrganizerTrigger = {
  disabled: boolean;
  disabledHint?: string;
  label: string;
};

export type LibraryCollectionOrganizerSurfaceState =
  | { phase: "closed" }
  | {
      phase: "prompt";
      title: string;
      instruction: string;
      error: LibraryCollectionOrganizerError | null;
      previewDisabled: boolean;
    }
  | { phase: "loading"; title: string }
  | {
      phase: "initial-preview";
      title: string;
      preview: LibraryCollectionAIPreviewResponse;
    }
  | {
      phase: "pending-preview";
      title: string;
      preview: LibraryCollectionAIPendingPreviewResponse;
    }
  | { phase: "applying"; title: string }
  | {
      phase: "pending-error";
      title: string;
      error: LibraryCollectionOrganizerError;
    };

export type LibraryCollectionOrganizerSurfaceActions = {
  applyInitialPreview: () => void;
  applyPendingPreview: () => void;
  changeInstruction: (instruction: string) => void;
  close: () => void;
  editInstruction: () => void;
  open: () => void;
  openSettings: () => void;
  previewInitial: () => void;
  retryPendingPreview: () => void;
};

export type LibraryCollectionOrganizerSurfaceProps = {
  actions: LibraryCollectionOrganizerSurfaceActions;
  state: LibraryCollectionOrganizerSurfaceState;
  trigger: LibraryCollectionOrganizerTrigger;
  sourceType?: string;
  /** A bounded preview can place the trigger and sheet in separate containers. */
  renderPresentation?: (presentation: OrganizerPresentation) => ReactNode;
};

type OrganizerPresentation = {
  trigger: ReactNode;
  sheet: NativeBottomSheetProps;
};

type PreviewRow = {
  eyebrow?: string;
  itemCount: number;
  items: LibraryCollectionAIBook[];
  key: string;
  summary?: string | null;
  title: string;
};

const bookMeta = (book: LibraryCollectionAIBook) =>
  [
    book.author,
    book.series,
    book.narrator,
    book.language,
    book.source_format?.toUpperCase(),
  ]
    .filter((value): value is string => Boolean(value?.trim()))
    .join(" · ");

const fallbackQuality = (): LibraryCollectionAIPreviewQuality => ({
  status: "degraded",
  checked_item_count: 0,
  fallback_item_count: 0,
  fallback_item_ids: [],
  warnings: [],
});

function GlossyWandIcon() {
  const themedStyles = useThemedStyles(organizerStyles);
  const { colors } = useMobileTheme();
  const sheenX = useRef(new Animated.Value(AI_ICON_SHEEN_START_X)).current;
  const counterSheenX = useMemo(
    () =>
      sheenX.interpolate({
        inputRange: [AI_ICON_SHEEN_START_X, 20],
        outputRange: [AI_ICON_SHEEN_WIDTH, -20],
      }),
    [sheenX],
  );

  useEffect(() => {
    let active = true;
    let animation: ReturnType<typeof Animated.loop> | null = null;

    void AccessibilityInfo.isReduceMotionEnabled()
      .then((reduceMotionEnabled) => {
        if (!active || reduceMotionEnabled) return;
        animation = Animated.loop(
          Animated.sequence([
            Animated.delay(1900),
            Animated.timing(sheenX, {
              duration: 650,
              isInteraction: false,
              toValue: 20,
              useNativeDriver: true,
            }),
            Animated.timing(sheenX, {
              duration: 0,
              isInteraction: false,
              toValue: AI_ICON_SHEEN_START_X,
              useNativeDriver: true,
            }),
          ]),
        );
        animation.start();
      })
      .catch(() => undefined);

    return () => {
      active = false;
      animation?.stop();
      sheenX.setValue(AI_ICON_SHEEN_START_X);
    };
  }, [sheenX]);

  return (
    <View style={themedStyles.iconFrame}>
      <WandSparkles color={colors.text.secondary} size={20} />
      <Animated.View
        pointerEvents="none"
        style={[
          themedStyles.iconSheenClip,
          { transform: [{ translateX: sheenX }] },
        ]}
      >
        <Animated.View style={{ transform: [{ translateX: counterSheenX }] }}>
          <WandSparkles color={colors.overlay.white} size={20} />
        </Animated.View>
      </Animated.View>
    </View>
  );
}

function FooterButton({
  disabled = false,
  label,
  onPress,
  primary = false,
  showSpinner = false,
}: {
  disabled?: boolean;
  label: string;
  onPress?: () => void;
  primary?: boolean;
  showSpinner?: boolean;
}) {
  const themedStyles = useThemedStyles(organizerStyles);
  const { colors } = useMobileTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      android_ripple={{ color: colors.surface.subtle }}
      disabled={disabled}
      onPress={onPress}
      style={[
        themedStyles.actionButton,
        primary
          ? themedStyles.actionButtonPrimary
          : themedStyles.actionButtonGhost,
        disabled
          ? primary
            ? themedStyles.actionButtonPrimaryDisabled
            : themedStyles.actionButtonDisabled
          : null,
      ]}
    >
      {showSpinner ? (
        <ActivityIndicator
          color={primary ? colors.text.inverse : colors.text.muted}
          size="small"
        />
      ) : null}
      <Text
        numberOfLines={1}
        style={
          primary
            ? themedStyles.actionButtonTextPrimary
            : themedStyles.actionButtonTextGhost
        }
      >
        {label}
      </Text>
    </Pressable>
  );
}

function PreviewCollectionRow({
  fallbackItemIds,
  isLast,
  row,
}: {
  fallbackItemIds: Set<string>;
  isLast: boolean;
  row: PreviewRow;
}) {
  const { formatter, t } = useI18n();
  const themedStyles = useThemedStyles(organizerStyles);
  const { colors } = useMobileTheme();
  const [expanded, setExpanded] = useState(false);
  const countLabel = t("sources:organizer.counts.book", {
    count: row.itemCount,
    formattedCount: formatter.formatNumber(row.itemCount),
  });

  return (
    <View
      style={[
        themedStyles.previewRow,
        isLast ? themedStyles.previewRowLast : null,
      ]}
    >
      <Pressable
        accessibilityHint={
          expanded
            ? t("sources:organizer.a11y.collapse")
            : t("sources:organizer.a11y.expand")
        }
        accessibilityLabel={t("sources:organizer.a11y.row", {
          count: countLabel,
          title: row.title,
        })}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        android_ripple={{ color: colors.surface.subtle }}
        onPress={() => setExpanded((current) => !current)}
        style={themedStyles.previewRowHeader}
      >
        <View style={themedStyles.previewRowText}>
          {row.eyebrow ? (
            <Text style={themedStyles.eyebrow}>{row.eyebrow}</Text>
          ) : null}
          <View
            style={themedStyles.previewRowHeading}
            testID={`library-collection-preview-heading-${row.key}`}
          >
            <Text numberOfLines={1} style={themedStyles.previewTitle}>
              {row.title}
            </Text>
            <Text style={themedStyles.rowCount}>{countLabel}</Text>
          </View>
          {row.summary ? (
            <Text numberOfLines={2} style={themedStyles.previewSummary}>
              {row.summary}
            </Text>
          ) : null}
        </View>
        <View
          pointerEvents="none"
          style={themedStyles.previewChevron}
          testID={`library-collection-preview-chevron-${row.key}`}
        >
          {expanded ? (
            <ChevronUp color={colors.text.muted} size={17} />
          ) : (
            <ChevronDown color={colors.text.muted} size={17} />
          )}
        </View>
      </Pressable>
      {expanded ? (
        <View
          style={themedStyles.bookList}
          testID={`library-collection-preview-books-${row.key}`}
        >
          {row.items.length > 0 ? (
            row.items.map((book, index) => {
              const metadata = bookMeta(book);
              const needsReview = fallbackItemIds.has(book.item_id);
              const detail = [
                metadata,
                needsReview
                  ? t("sources:organizer.bookList.keptUnclassified")
                  : "",
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <View
                  key={book.item_id}
                  style={[
                    themedStyles.bookRow,
                    index > 0 ? themedStyles.bookRowDivider : null,
                  ]}
                >
                  <Text style={themedStyles.bookTitle}>{book.title}</Text>
                  {detail ? (
                    <Text style={themedStyles.bookMeta}>{detail}</Text>
                  ) : null}
                </View>
              );
            })
          ) : (
            <Text style={themedStyles.emptyBookList}>
              {t("sources:organizer.bookList.empty")}
            </Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

function PreviewCollectionList({
  fallbackItemIds,
  rows,
}: {
  fallbackItemIds: Set<string>;
  rows: PreviewRow[];
}) {
  const themedStyles = useThemedStyles(organizerStyles);
  return (
    <View style={themedStyles.previewList}>
      {rows.map((row, index) => (
        <PreviewCollectionRow
          key={row.key}
          fallbackItemIds={fallbackItemIds}
          isLast={index === rows.length - 1}
          row={row}
        />
      ))}
    </View>
  );
}

function PreviewOverview({
  description,
  meta,
  title,
}: {
  description: string;
  meta: string[];
  title: string;
}) {
  const themedStyles = useThemedStyles(organizerStyles);
  return (
    <View
      style={themedStyles.previewHeader}
      testID="library-collection-preview-overview"
    >
      <Text style={themedStyles.previewHeadline}>{title}</Text>
      <Text style={themedStyles.previewMeta}>{meta.join("  ·  ")}</Text>
      <Text style={themedStyles.previewDescription}>{description}</Text>
    </View>
  );
}

function InitialPreview({
  preview,
}: {
  preview: LibraryCollectionAIPreviewResponse;
}) {
  const { formatter, t } = useI18n();
  const collections = preview.collections ?? [];
  const unclassifiedItems = preview.unclassified_items ?? [];
  const quality = preview.quality ?? fallbackQuality();
  const assignedItemIds = new Set(
    collections.flatMap((collection) => collection.item_ids ?? []),
  );
  const fallbackItemIds = new Set(quality.fallback_item_ids ?? []);
  const rows: PreviewRow[] = [
    ...collections.map((collection) => ({
      itemCount: collection.item_count,
      items: collection.items ?? [],
      key: collection.candidate_key,
      summary: collection.summary,
      title: collection.title,
    })),
    {
      itemCount: unclassifiedItems.length,
      items: unclassifiedItems,
      key: "system:unclassified",
      summary: t("sources:organizer.rows.unclassifiedSummary"),
      title: t("sources:organizer.rows.unclassified"),
    },
  ];

  return (
    <View>
      <PreviewOverview
        description={t("sources:organizer.initial.mobileDescription")}
        meta={[
          t("sources:organizer.counts.collection", {
            count: collections.length,
            formattedCount: formatter.formatNumber(collections.length),
          }),
          t("sources:organizer.counts.categorized", {
            formattedCount: formatter.formatNumber(assignedItemIds.size),
          }),
          t("sources:organizer.counts.unclassified", {
            formattedCount: formatter.formatNumber(unclassifiedItems.length),
          }),
        ]}
        title={t("sources:organizer.initial.title")}
      />
      <PreviewCollectionList fallbackItemIds={fallbackItemIds} rows={rows} />
    </View>
  );
}

function PendingPreview({
  preview,
}: {
  preview: LibraryCollectionAIPendingPreviewResponse;
}) {
  const { formatter, t } = useI18n();
  const existing = (preview.existing_collections ?? []).filter(
    (collection) => collection.item_count > 0,
  );
  const proposed = preview.proposed_collections ?? [];
  const unclassifiedItems = preview.unclassified_items ?? [];
  const quality = preview.quality ?? fallbackQuality();
  const fallbackItemIds = new Set(quality.fallback_item_ids ?? []);
  const rows: PreviewRow[] = [
    ...existing.map((collection) => ({
      eyebrow: t("sources:organizer.rows.joinExisting"),
      itemCount: collection.item_count,
      items: collection.items ?? [],
      key: collection.collection_key,
      summary: collection.summary,
      title: collection.title,
    })),
    ...proposed.map((collection) => ({
      eyebrow: t("sources:organizer.rows.createNew"),
      itemCount: collection.item_count,
      items: collection.items ?? [],
      key: collection.candidate_key,
      summary: collection.summary,
      title: collection.title,
    })),
    ...(unclassifiedItems.length > 0
      ? [
          {
            eyebrow: t("sources:organizer.rows.keepUnclassified"),
            itemCount: unclassifiedItems.length,
            items: unclassifiedItems,
            key: "system:unclassified",
            summary: t("sources:organizer.rows.keepUnclassifiedSummary"),
            title: t("sources:organizer.rows.unclassified"),
          },
        ]
      : []),
  ];

  return (
    <View>
      <PreviewOverview
        description={t("sources:organizer.pending.description")}
        meta={[
          t("sources:organizer.counts.newBook", {
            count: preview.pending_item_count,
            formattedCount: formatter.formatNumber(preview.pending_item_count),
          }),
          t("sources:organizer.counts.joiningExisting", {
            formattedCount: formatter.formatNumber(existing.length),
          }),
          t("sources:organizer.counts.newCollection", {
            count: proposed.length,
            formattedCount: formatter.formatNumber(proposed.length),
          }),
          t("sources:organizer.counts.unclassified", {
            formattedCount: formatter.formatNumber(unclassifiedItems.length),
          }),
        ]}
        title={t("sources:organizer.pending.title")}
      />
      <PreviewCollectionList fallbackItemIds={fallbackItemIds} rows={rows} />
    </View>
  );
}

function ErrorMessage({
  error,
  onOpenSettings,
}: {
  error: LibraryCollectionOrganizerError;
  onOpenSettings: () => void;
}) {
  const { t } = useI18n();
  const themedStyles = useThemedStyles(organizerStyles);
  const { colors } = useMobileTheme();
  return (
    <View accessibilityRole="alert" style={themedStyles.errorBlock}>
      <Text style={themedStyles.errorTitle}>
        {t("sources:organizer.mobileErrorTitle")}
      </Text>
      <Text style={themedStyles.errorMessage}>{error.message}</Text>
      {error.openSettings ? (
        <Pressable
          accessibilityRole="button"
          onPress={onOpenSettings}
          android_ripple={{ color: colors.surface.subtle }}
          style={themedStyles.settingsLink}
        >
          <Settings color={colors.action.primaryBg} size={17} />
          <Text style={themedStyles.settingsLinkText}>
            {t("sources:organizer.actions.openSettings")}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function LibraryCollectionOrganizerSurface({
  actions,
  state,
  trigger,
  sourceType = "reading",
  renderPresentation,
}: LibraryCollectionOrganizerSurfaceProps) {
  const { formatter, t } = useI18n();
  const instructionExamples = libraryCollectionOrganizerExamples(sourceType, t);
  const themedStyles = useThemedStyles(organizerStyles);
  const { colors } = useMobileTheme();
  const isOpen = state.phase !== "closed";
  const isReviewingPreview =
    state.phase === "initial-preview" || state.phase === "pending-preview";
  const locksSheetDismissal = isReviewingPreview || state.phase === "applying";
  const dialogTitle = isOpen ? state.title : trigger.label;

  const footer = (() => {
    switch (state.phase) {
      case "loading":
        return (
          <FooterButton
            label={t("sources:organizer.actions.cancel")}
            onPress={actions.close}
          />
        );
      case "applying":
        return (
          <FooterButton
            disabled
            label={t("sources:organizer.actions.applying")}
            primary
            showSpinner
          />
        );
      case "initial-preview":
        return (
          <>
            <FooterButton
              label={t("sources:organizer.actions.editInstruction")}
              onPress={actions.editInstruction}
            />
            <FooterButton
              disabled={(state.preview.collections ?? []).length === 0}
              label={t("sources:organizer.actions.applyCollections")}
              onPress={actions.applyInitialPreview}
              primary
            />
          </>
        );
      case "pending-preview":
        return (
          <>
            <FooterButton
              label={t("sources:organizer.actions.cancel")}
              onPress={actions.close}
            />
            <FooterButton
              disabled={pendingItemIdsFromPreview(state.preview).length === 0}
              label={t("sources:organizer.actions.applyDecisions")}
              onPress={actions.applyPendingPreview}
              primary
            />
          </>
        );
      case "pending-error":
        return (
          <>
            <FooterButton
              label={t("sources:organizer.actions.cancel")}
              onPress={actions.close}
            />
            <FooterButton
              label={t("sources:organizer.actions.tryAgain")}
              onPress={actions.retryPendingPreview}
              primary
            />
          </>
        );
      case "prompt":
      case "closed":
        return null;
    }
  })();

  const presentation = {
    trigger: (
      <StyledPressable
        accessibilityHint={
          trigger.disabled
            ? trigger.disabledHint
            : t("sources:organizer.a11y.openPreview")
        }
        accessibilityLabel={trigger.label}
        accessibilityRole="button"
        accessibilityState={{ disabled: trigger.disabled }}
        disabled={trigger.disabled}
        hitSlop={8}
        onPress={actions.open}
        style={({ pressed }) => [
          themedStyles.trigger,
          trigger.disabled ? themedStyles.triggerDisabled : null,
          pressed ? themedStyles.triggerPressed : null,
        ]}
      >
        <GlossyWandIcon />
      </StyledPressable>
    ),
    sheet: {
      backgroundColor: colors.surface.card,
      backdropTestID: "library-collection-organizer-backdrop",
      dismissible: !locksSheetDismissal,
      maxDynamicHeightRatio: 0.85,
      onDismiss: actions.close,
      showDragIndicator: !locksSheetDismissal,
      testID: "library-collection-organizer-sheet",
      visible: isOpen,
      children: (
        <SafeAreaView
          edges={renderPresentation ? [] : ["bottom"]}
          style={themedStyles.sheetPanel}
        >
          <View style={themedStyles.sheetPanel}>
            <View style={themedStyles.header}>
              <Text numberOfLines={2} style={themedStyles.headerTitle}>
                {dialogTitle}
              </Text>
              <Pressable
                accessibilityLabel={t("sources:organizer.a11y.closeDialog")}
                accessibilityRole="button"
                disabled={state.phase === "applying"}
                hitSlop={6}
                onPress={actions.close}
                android_ripple={{ color: colors.surface.subtle }}
                style={themedStyles.closeButton}
              >
                <X color={colors.text.muted} size={21} />
              </Pressable>
            </View>

            <ScrollView
              keyboardShouldPersistTaps="handled"
              nestedScrollEnabled
              style={themedStyles.body}
              contentContainerStyle={themedStyles.bodyContent}
              testID="library-collection-organizer-body"
            >
              {state.phase === "loading" ? (
                <View
                  accessibilityRole="progressbar"
                  style={themedStyles.loadingBlock}
                >
                  <ActivityIndicator color={colors.text.muted} size="small" />
                  <Text style={themedStyles.loadingTitle}>
                    {t("sources:organizer.loading.creating")}
                  </Text>
                  <Text style={themedStyles.loadingMessage}>
                    {t("sources:organizer.loading.creatingMessage")}
                  </Text>
                </View>
              ) : state.phase === "applying" ? (
                <View
                  accessibilityRole="progressbar"
                  style={themedStyles.loadingBlock}
                >
                  <ActivityIndicator color={colors.text.muted} size="small" />
                  <Text style={themedStyles.loadingTitle}>
                    {t("sources:organizer.loading.applying")}
                  </Text>
                </View>
              ) : state.phase === "initial-preview" ? (
                <InitialPreview preview={state.preview} />
              ) : state.phase === "pending-preview" ? (
                <PendingPreview preview={state.preview} />
              ) : state.phase === "pending-error" ? (
                <ErrorMessage
                  error={state.error}
                  onOpenSettings={actions.openSettings}
                />
              ) : state.phase === "prompt" ? (
                <View testID="library-collection-organizer-prompt">
                  {state.error ? (
                    <ErrorMessage
                      error={state.error}
                      onOpenSettings={actions.openSettings}
                    />
                  ) : null}
                  <Text style={themedStyles.fieldLabel}>
                    {t("sources:organizer.prompt.label")}
                  </Text>
                  <View style={themedStyles.inputShell}>
                    <TextInput
                      accessibilityLabel={t("sources:organizer.prompt.label")}
                      autoCapitalize="sentences"
                      maxLength={INSTRUCTION_MAX_LENGTH}
                      multiline
                      onChangeText={actions.changeInstruction}
                      placeholder={
                        sourceType === "reading"
                          ? t("sources:organizer.prompt.placeholder")
                          : instructionExamples[0].instruction
                      }
                      placeholderTextColor={colors.text.muted}
                      style={themedStyles.input}
                      value={state.instruction}
                    />
                    <View style={themedStyles.inputActionRow}>
                      <Text
                        numberOfLines={1}
                        style={[themedStyles.fieldHint, themedStyles.inputHint]}
                      >
                        {t("sources:organizer.prompt.hint")} ·{" "}
                        {formatter.formatNumber(state.instruction.length)}/
                        {formatter.formatNumber(INSTRUCTION_MAX_LENGTH)}
                      </Text>
                      <Pressable
                        accessibilityHint={t("sources:organizer.a11y.sendHint")}
                        accessibilityLabel={t("sources:organizer.a11y.send")}
                        accessibilityRole="button"
                        accessibilityState={{
                          disabled: state.previewDisabled,
                        }}
                        disabled={state.previewDisabled}
                        hitSlop={4}
                        onPress={actions.previewInitial}
                        style={[
                          themedStyles.sendButton,
                          state.previewDisabled
                            ? themedStyles.sendButtonDisabled
                            : null,
                        ]}
                        testID="library-collection-send"
                      >
                        <Send color={colors.text.inverse} size={17} />
                      </Pressable>
                    </View>
                  </View>

                  <View
                    style={themedStyles.quickReplies}
                    testID="library-collection-quick-replies"
                  >
                    {instructionExamples.map((example, index) => {
                      const selected =
                        state.instruction === example.instruction;
                      return (
                        <Pressable
                          key={example.label}
                          accessibilityHint={t("sources:organizer.a11y.fill", {
                            instruction: example.instruction,
                          })}
                          accessibilityLabel={example.label}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          onPress={() =>
                            actions.changeInstruction(example.instruction)
                          }
                          android_ripple={{
                            color: colors.surface.subtle,
                          }}
                          style={[
                            themedStyles.quickReply,
                            selected ? themedStyles.quickReplySelected : null,
                          ]}
                          testID={`library-collection-quick-reply-${index}`}
                        >
                          <Text
                            style={[
                              themedStyles.quickReplyText,
                              selected
                                ? themedStyles.quickReplyTextSelected
                                : null,
                            ]}
                          >
                            {example.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  <View style={themedStyles.privacy}>
                    <Info color={colors.text.muted} size={17} />
                    <Text style={themedStyles.privacyText}>
                      {t("sources:organizer.prompt.privacy")}
                    </Text>
                  </View>
                </View>
              ) : null}
            </ScrollView>

            {footer ? (
              <View
                style={themedStyles.footer}
                testID="library-collection-organizer-footer"
              >
                {footer}
              </View>
            ) : null}
          </View>
        </SafeAreaView>
      ),
    },
  } satisfies OrganizerPresentation;

  if (renderPresentation) return renderPresentation(presentation);
  return (
    <>
      {presentation.trigger}
      <LibraryCollectionOrganizerSheet {...presentation.sheet} />
    </>
  );
}
