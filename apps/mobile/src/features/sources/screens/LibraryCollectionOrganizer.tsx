import { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import {
  ApiError,
  type LibraryCollectionAIApplyResponse,
  type LibraryCollectionAIBook,
  type LibraryCollectionAIPendingPreviewResponse,
  type LibraryCollectionAIPreviewQuality,
  type LibraryCollectionAIPreviewResponse,
  type LocalSourceLibrarySource,
  sourcesApi,
} from "@lumoralingo/api";
import {
  MAX_AI_PREVIEW_BOOKS,
  hasConfirmedIntentScheme,
  itemCountForSource,
  pendingItemCount,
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

import { NativeBottomSheet } from "../../../components/ui/NativeBottomSheet";
import { mobileRoutes } from "../../../navigation/routes";
import { colorTokens } from "../../../styles/tokens";
import {
  AI_ICON_SHEEN_WIDTH,
  organizerStyles as styles,
} from "./LibraryCollectionOrganizer.styles";

const INSTRUCTION_MAX_LENGTH = 1000;
const AI_ICON_SHEEN_START_X = -AI_ICON_SHEEN_WIDTH;
const INSTRUCTION_EXAMPLES = [
  {
    label: "Topic & series",
    instruction:
      "Group by topic, and keep books from the same series together.",
  },
  {
    label: "English level",
    instruction:
      "Group by English level: beginner, intermediate, and advanced.",
  },
  {
    label: "Book type",
    instruction:
      "Separate fiction, nonfiction, language learning, and reference books.",
  },
] as const;

type OrganizerMode = "initial" | "pending";
type OrganizerStep =
  | "prompt"
  | "loading"
  | "initial-preview"
  | "pending-preview"
  | "applying"
  | "pending-error";

type OrganizerError = {
  message: string;
  openSettings: boolean;
};

type OrganizerClient = Pick<
  typeof sourcesApi,
  | "applyLibraryCollectionAI"
  | "applyPendingLibraryCollectionAI"
  | "previewLibraryCollectionAI"
  | "previewPendingLibraryCollectionAI"
>;

type LibraryCollectionOrganizerProps = {
  client?: OrganizerClient;
  onApplied: (message: string) => Promise<void> | void;
  source: LocalSourceLibrarySource;
};

type PreviewRow = {
  eyebrow?: string;
  itemCount: number;
  items: LibraryCollectionAIBook[];
  key: string;
  summary?: string | null;
  title: string;
};

const pluralize = (count: number, singular: string, plural = `${singular}s`) =>
  `${count} ${count === 1 ? singular : plural}`;

const isAbortError = (error: unknown) =>
  error instanceof Error && error.name === "AbortError";

const detailMessage = (details: unknown): string | null => {
  if (typeof details === "string" && details.trim()) return details.trim();
  if (!details || typeof details !== "object") return null;
  const record = details as Record<string, unknown>;
  if (typeof record.detail === "string" && record.detail.trim()) {
    return record.detail.trim();
  }
  if (typeof record.message === "string" && record.message.trim()) {
    return record.message.trim();
  }
  return null;
};

const organizerError = (error: unknown): OrganizerError => {
  if (error instanceof ApiError) {
    if (error.status === 409) {
      return {
        message:
          "The bookshelf or collection scheme changed. Create a fresh preview before applying.",
        openSettings: false,
      };
    }
    if (error.status === 503) {
      return {
        message:
          "The configured AI is unavailable. Check the AI provider in Settings, then try again.",
        openSettings: true,
      };
    }
    if (error.status === 413) {
      return {
        message:
          detailMessage(error.details) ??
          "This shelf is too large for one AI organization preview.",
        openSettings: false,
      };
    }
    return {
      message:
        detailMessage(error.details) ||
        error.message ||
        "The AI organization request failed.",
      openSettings: false,
    };
  }
  return {
    message:
      error instanceof Error && error.message.trim()
        ? error.message
        : "The AI organization request failed.",
    openSettings: false,
  };
};

const bookMeta = (book: LibraryCollectionAIBook) =>
  [book.author, book.language, book.source_format?.toUpperCase()]
    .filter((value): value is string => Boolean(value?.trim()))
    .join(" · ");

const fallbackQuality = (): LibraryCollectionAIPreviewQuality => ({
  status: "degraded",
  checked_item_count: 0,
  fallback_item_count: 0,
  fallback_item_ids: [],
  warnings: ["No independent quality result was returned."],
});

const appliedMessage = (
  response: LibraryCollectionAIApplyResponse,
  prefix: string,
) => {
  const count = response.unclassified_item_count;
  return `${prefix} ${pluralize(count, "book")} ${count === 1 ? "remains" : "remain"} in Unclassified.`;
};

function GlossyWandIcon() {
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
    <View style={styles.iconFrame}>
      <WandSparkles color={colorTokens.text.secondary} size={20} />
      <Animated.View
        pointerEvents="none"
        style={[styles.iconSheenClip, { transform: [{ translateX: sheenX }] }]}
      >
        <Animated.View style={{ transform: [{ translateX: counterSheenX }] }}>
          <WandSparkles color={colorTokens.overlay.white} size={20} />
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
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      android_ripple={{ color: colorTokens.surface.subtle }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.actionButton,
        primary ? styles.actionButtonPrimary : styles.actionButtonGhost,
        disabled
          ? primary
            ? styles.actionButtonPrimaryDisabled
            : styles.actionButtonDisabled
          : null,
      ]}
    >
      {showSpinner ? (
        <ActivityIndicator
          color={primary ? colorTokens.text.inverse : colorTokens.text.muted}
          size="small"
        />
      ) : null}
      <Text
        numberOfLines={1}
        style={
          primary
            ? styles.actionButtonTextPrimary
            : styles.actionButtonTextGhost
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
  const [expanded, setExpanded] = useState(false);

  const countLabel = pluralize(row.itemCount, "book");

  return (
    <View style={[styles.previewRow, isLast ? styles.previewRowLast : null]}>
      <Pressable
        accessibilityHint={
          expanded ? "Collapses the book list." : "Expands the book list."
        }
        accessibilityLabel={`${row.title}, ${countLabel}`}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        android_ripple={{ color: colorTokens.surface.subtle }}
        onPress={() => setExpanded((current) => !current)}
        style={styles.previewRowHeader}
      >
        <View style={styles.previewRowText}>
          {row.eyebrow ? (
            <Text style={styles.eyebrow}>{row.eyebrow}</Text>
          ) : null}
          <View
            style={styles.previewRowHeading}
            testID={`library-collection-preview-heading-${row.key}`}
          >
            <Text numberOfLines={1} style={styles.previewTitle}>
              {row.title}
            </Text>
            <Text style={styles.rowCount}>{countLabel}</Text>
          </View>
          {row.summary ? (
            <Text numberOfLines={2} style={styles.previewSummary}>
              {row.summary}
            </Text>
          ) : null}
        </View>
        <View
          pointerEvents="none"
          style={styles.previewChevron}
          testID={`library-collection-preview-chevron-${row.key}`}
        >
          {expanded ? (
            <ChevronUp color={colorTokens.text.muted} size={17} />
          ) : (
            <ChevronDown color={colorTokens.text.muted} size={17} />
          )}
        </View>
      </Pressable>
      {expanded ? (
        <View
          style={styles.bookList}
          testID={`library-collection-preview-books-${row.key}`}
        >
          {row.items.length > 0 ? (
            row.items.map((book, index) => {
              const metadata = bookMeta(book);
              const needsReview = fallbackItemIds.has(book.item_id);
              const detail = [
                metadata,
                needsReview ? "Kept unclassified after AI checks" : "",
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <View
                  key={book.item_id}
                  style={[
                    styles.bookRow,
                    index > 0 ? styles.bookRowDivider : null,
                  ]}
                >
                  <Text style={styles.bookTitle}>{book.title}</Text>
                  {detail ? (
                    <Text style={styles.bookMeta}>{detail}</Text>
                  ) : null}
                </View>
              );
            })
          ) : (
            <Text style={styles.emptyBookList}>
              No current books. This collection can still be used for future
              books.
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
  return (
    <View style={styles.previewList}>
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
  return (
    <View
      style={styles.previewHeader}
      testID="library-collection-preview-overview"
    >
      <Text style={styles.previewHeadline}>{title}</Text>
      <Text style={styles.previewMeta}>{meta.join("  ·  ")}</Text>
      <Text style={styles.previewDescription}>{description}</Text>
    </View>
  );
}

function InitialPreview({
  preview,
}: {
  preview: LibraryCollectionAIPreviewResponse;
}) {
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
      summary: "Books that do not safely match a confirmed collection.",
      title: "Unclassified",
    },
  ];

  return (
    <View>
      <PreviewOverview
        description="Review this structure before applying it to your shelf."
        meta={[
          pluralize(collections.length, "collection"),
          `${assignedItemIds.size} categorized`,
          `${unclassifiedItems.length} unclassified`,
        ]}
        title="Proposed collections"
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
  const existing = (preview.existing_collections ?? []).filter(
    (collection) => collection.item_count > 0,
  );
  const proposed = preview.proposed_collections ?? [];
  const unclassifiedItems = preview.unclassified_items ?? [];
  const quality = preview.quality ?? fallbackQuality();
  const fallbackItemIds = new Set(quality.fallback_item_ids ?? []);
  const rows: PreviewRow[] = [
    ...existing.map((collection) => ({
      eyebrow: "Join existing collection",
      itemCount: collection.item_count,
      items: collection.items ?? [],
      key: collection.collection_key,
      summary: collection.summary,
      title: collection.title,
    })),
    ...proposed.map((collection) => ({
      eyebrow: "Create new collection",
      itemCount: collection.item_count,
      items: collection.items ?? [],
      key: collection.candidate_key,
      summary: collection.summary,
      title: collection.title,
    })),
    ...(unclassifiedItems.length > 0
      ? [
          {
            eyebrow: "Keep unclassified",
            itemCount: unclassifiedItems.length,
            items: unclassifiedItems,
            key: "system:unclassified",
            summary:
              "These books will remain available from All books and Unclassified.",
            title: "Unclassified",
          },
        ]
      : []),
  ];

  return (
    <View>
      <PreviewOverview
        description="Existing book memberships will not change."
        meta={[
          pluralize(preview.pending_item_count, "new book"),
          `${existing.length} joining existing`,
          `${proposed.length} new ${proposed.length === 1 ? "collection" : "collections"}`,
          `${unclassifiedItems.length} unclassified`,
        ]}
        title="Review decisions"
      />
      <PreviewCollectionList fallbackItemIds={fallbackItemIds} rows={rows} />
    </View>
  );
}

function ErrorMessage({
  error,
  onOpenSettings,
}: {
  error: OrganizerError;
  onOpenSettings: () => void;
}) {
  return (
    <View accessibilityRole="alert" style={styles.errorBlock}>
      <Text style={styles.errorTitle}>AI organization was not completed</Text>
      <Text style={styles.errorMessage}>{error.message}</Text>
      {error.openSettings ? (
        <Pressable
          accessibilityRole="button"
          onPress={onOpenSettings}
          android_ripple={{ color: colorTokens.surface.subtle }}
          style={styles.settingsLink}
        >
          <Settings color={colorTokens.action.primaryBg} size={17} />
          <Text style={styles.settingsLinkText}>Open Settings</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function LibraryCollectionOrganizer({
  client = sourcesApi,
  onApplied,
  source,
}: LibraryCollectionOrganizerProps) {
  const router = useRouter();
  const requestControllerRef = useRef<AbortController | null>(null);
  const [visible, setVisible] = useState(false);
  const [mode, setMode] = useState<OrganizerMode>("initial");
  const [step, setStep] = useState<OrganizerStep>("prompt");
  const [instruction, setInstruction] = useState("");
  const [error, setError] = useState<OrganizerError | null>(null);
  const [initialPreview, setInitialPreview] =
    useState<LibraryCollectionAIPreviewResponse | null>(null);
  const [pendingPreview, setPendingPreview] =
    useState<LibraryCollectionAIPendingPreviewResponse | null>(null);

  useEffect(
    () => () => {
      requestControllerRef.current?.abort();
    },
    [],
  );

  const itemCount = itemCountForSource(source);
  const hasIntentScheme = hasConfirmedIntentScheme(source);
  const pendingCount = pendingItemCount(source);
  const pendingModeAvailable = pendingCount > 0;
  const initialPreviewTooLarge = itemCount > MAX_AI_PREVIEW_BOOKS;
  const normalizedInstruction = instruction.trim();
  const isReviewingPreview =
    step === "initial-preview" || step === "pending-preview";
  const locksSheetDismissal = isReviewingPreview || step === "applying";

  const triggerLabel = pendingModeAvailable
    ? `Review ${pendingCount} new`
    : hasIntentScheme
      ? "Reorganize with AI"
      : "Organize with AI";
  const dialogTitle =
    mode === "pending"
      ? "Review new books"
      : hasIntentScheme
        ? "Reorganize books with AI"
        : "Organize books with AI";

  const beginRequest = () => {
    requestControllerRef.current?.abort();
    const controller = new AbortController();
    requestControllerRef.current = controller;
    return controller;
  };

  const closeDialog = () => {
    if (step === "applying") return;
    requestControllerRef.current?.abort();
    requestControllerRef.current = null;
    setVisible(false);
    setStep("prompt");
    setError(null);
    setInitialPreview(null);
    setPendingPreview(null);
  };

  const finishSuccessfully = async (message: string) => {
    requestControllerRef.current = null;
    setVisible(false);
    setStep("prompt");
    setError(null);
    setInitialPreview(null);
    setPendingPreview(null);
    await onApplied(message);
  };

  const runInitialPreview = async () => {
    if (!normalizedInstruction || initialPreviewTooLarge) return;
    const controller = beginRequest();
    setError(null);
    setInitialPreview(null);
    setStep("loading");
    try {
      const preview = await client.previewLibraryCollectionAI(
        {
          source_id: source.source_id,
          instruction: normalizedInstruction,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setInitialPreview(preview);
      setStep("initial-preview");
    } catch (requestError) {
      if (controller.signal.aborted || isAbortError(requestError)) return;
      setError(organizerError(requestError));
      setStep("prompt");
    } finally {
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
      }
    }
  };

  const runPendingPreview = async () => {
    const controller = beginRequest();
    setError(null);
    setPendingPreview(null);
    setStep("loading");
    try {
      const preview = await client.previewPendingLibraryCollectionAI(
        { source_id: source.source_id },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setPendingPreview(preview);
      setStep("pending-preview");
    } catch (requestError) {
      if (controller.signal.aborted || isAbortError(requestError)) return;
      setError(organizerError(requestError));
      setStep("pending-error");
    } finally {
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
      }
    }
  };

  const openOrganizer = () => {
    setVisible(true);
    setError(null);
    setInitialPreview(null);
    setPendingPreview(null);
    if (pendingModeAvailable) {
      setMode("pending");
      void runPendingPreview();
      return;
    }
    setMode("initial");
    setStep("prompt");
  };

  const applyInitialPreview = async () => {
    if (!initialPreview || (initialPreview.collections ?? []).length === 0) {
      return;
    }
    const controller = beginRequest();
    setError(null);
    setStep("applying");
    try {
      const response = await client.applyLibraryCollectionAI(
        {
          source_id: initialPreview.source_id,
          instruction: initialPreview.instruction,
          inventory_fingerprint: initialPreview.inventory_fingerprint,
          collections: (initialPreview.collections ?? []).map((collection) => ({
            title: collection.title,
            summary: collection.summary,
            item_ids: collection.item_ids ?? [],
          })),
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      await finishSuccessfully(
        appliedMessage(
          response,
          `${pluralize(response.collections?.length ?? 0, "collection")} applied.`,
        ),
      );
    } catch (requestError) {
      if (controller.signal.aborted || isAbortError(requestError)) return;
      setError(organizerError(requestError));
      setInitialPreview(null);
      setStep("prompt");
    } finally {
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
      }
    }
  };

  const applyPendingPreview = async () => {
    if (!pendingPreview) return;
    const pendingItemIds = pendingItemIdsFromPreview(pendingPreview);
    if (pendingItemIds.length === 0) return;
    const controller = beginRequest();
    setError(null);
    setStep("applying");
    try {
      const response = await client.applyPendingLibraryCollectionAI(
        {
          source_id: pendingPreview.source_id,
          inventory_fingerprint: pendingPreview.inventory_fingerprint,
          collection_fingerprint: pendingPreview.collection_fingerprint,
          pending_item_ids: pendingItemIds,
          existing_assignments: (pendingPreview.existing_collections ?? []).map(
            (collection) => ({
              collection_key: collection.collection_key,
              item_ids: collection.item_ids ?? [],
            }),
          ),
          proposed_collections: (pendingPreview.proposed_collections ?? []).map(
            (collection) => ({
              title: collection.title,
              summary: collection.summary,
              item_ids: collection.item_ids ?? [],
            }),
          ),
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      await finishSuccessfully(
        appliedMessage(
          response,
          `${pluralize(pendingPreview.pending_item_count, "new book")} reviewed.`,
        ),
      );
    } catch (requestError) {
      if (controller.signal.aborted || isAbortError(requestError)) return;
      setError(organizerError(requestError));
      setPendingPreview(null);
      setStep("pending-error");
    } finally {
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
      }
    }
  };

  const openSettings = () => {
    closeDialog();
    router.push(mobileRoutes.tabSettings() as never);
  };

  const footer = (() => {
    if (step === "loading") {
      return <FooterButton label="Cancel" onPress={closeDialog} />;
    }
    if (step === "applying") {
      return <FooterButton disabled label="Applying…" primary showSpinner />;
    }
    if (step === "initial-preview") {
      return (
        <>
          <FooterButton
            label="Edit instruction"
            onPress={() => {
              setError(null);
              setInitialPreview(null);
              setStep("prompt");
            }}
          />
          <FooterButton
            disabled={
              !initialPreview || (initialPreview.collections ?? []).length === 0
            }
            label="Apply collections"
            onPress={() => void applyInitialPreview()}
            primary
          />
        </>
      );
    }
    if (step === "pending-preview") {
      return (
        <>
          <FooterButton label="Cancel" onPress={closeDialog} />
          <FooterButton
            disabled={
              !pendingPreview ||
              pendingItemIdsFromPreview(pendingPreview).length === 0
            }
            label="Apply decisions"
            onPress={() => void applyPendingPreview()}
            primary
          />
        </>
      );
    }
    if (step === "pending-error") {
      return (
        <>
          <FooterButton label="Cancel" onPress={closeDialog} />
          <FooterButton
            label="Try again"
            onPress={() => void runPendingPreview()}
            primary
          />
        </>
      );
    }
    return null;
  })();

  return (
    <>
      <Pressable
        accessibilityHint={
          initialPreviewTooLarge && !pendingModeAvailable
            ? `AI organization supports up to ${MAX_AI_PREVIEW_BOOKS} books per preview.`
            : "Opens a reviewable AI collection preview."
        }
        accessibilityLabel={triggerLabel}
        accessibilityRole="button"
        accessibilityState={{
          disabled: !pendingModeAvailable && initialPreviewTooLarge,
        }}
        disabled={!pendingModeAvailable && initialPreviewTooLarge}
        hitSlop={8}
        onPress={openOrganizer}
        style={({ pressed }) => [
          styles.trigger,
          !pendingModeAvailable && initialPreviewTooLarge
            ? styles.triggerDisabled
            : null,
          pressed ? styles.triggerPressed : null,
        ]}
      >
        <GlossyWandIcon />
      </Pressable>

      <NativeBottomSheet
        backgroundColor={colorTokens.surface.card}
        backdropTestID="library-collection-organizer-backdrop"
        dismissible={!locksSheetDismissal}
        maxDynamicHeightRatio={0.85}
        onDismiss={closeDialog}
        showDragIndicator={!locksSheetDismissal}
        testID="library-collection-organizer-sheet"
        visible={visible}
      >
        <SafeAreaView edges={["bottom"]} style={styles.sheetPanel}>
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            style={styles.sheetPanel}
          >
            <View style={styles.header}>
              <Text numberOfLines={2} style={styles.headerTitle}>
                {dialogTitle}
              </Text>
              <Pressable
                accessibilityLabel="Close dialog"
                accessibilityRole="button"
                disabled={step === "applying"}
                hitSlop={6}
                onPress={closeDialog}
                android_ripple={{ color: colorTokens.surface.subtle }}
                style={styles.closeButton}
              >
                <X color={colorTokens.text.muted} size={21} />
              </Pressable>
            </View>

            <ScrollView
              keyboardShouldPersistTaps="handled"
              nestedScrollEnabled
              style={styles.body}
              contentContainerStyle={styles.bodyContent}
              testID="library-collection-organizer-body"
            >
              {step === "loading" ? (
                <View
                  accessibilityRole="progressbar"
                  style={styles.loadingBlock}
                >
                  <ActivityIndicator
                    color={colorTokens.text.muted}
                    size="small"
                  />
                  <Text style={styles.loadingTitle}>
                    Creating and checking suggestions…
                  </Text>
                  <Text style={styles.loadingMessage}>
                    Nothing changes until you review and apply the result.
                  </Text>
                </View>
              ) : step === "applying" ? (
                <View
                  accessibilityRole="progressbar"
                  style={styles.loadingBlock}
                >
                  <ActivityIndicator
                    color={colorTokens.text.muted}
                    size="small"
                  />
                  <Text style={styles.loadingTitle}>
                    Applying the reviewed collections…
                  </Text>
                </View>
              ) : step === "initial-preview" && initialPreview ? (
                <InitialPreview preview={initialPreview} />
              ) : step === "pending-preview" && pendingPreview ? (
                <PendingPreview preview={pendingPreview} />
              ) : step === "pending-error" && error ? (
                <ErrorMessage error={error} onOpenSettings={openSettings} />
              ) : (
                <View testID="library-collection-organizer-prompt">
                  {error ? (
                    <ErrorMessage error={error} onOpenSettings={openSettings} />
                  ) : null}
                  <Text style={styles.fieldLabel}>
                    How should this shelf be organized?
                  </Text>
                  <View style={styles.inputShell}>
                    <TextInput
                      accessibilityLabel="How should this shelf be organized?"
                      autoCapitalize="sentences"
                      maxLength={INSTRUCTION_MAX_LENGTH}
                      multiline
                      onChangeText={setInstruction}
                      placeholder="For example: group by topic, keep series together, and separate reference books."
                      placeholderTextColor={colorTokens.text.muted}
                      style={styles.input}
                      value={instruction}
                    />
                    <View style={styles.inputActionRow}>
                      <Text
                        numberOfLines={1}
                        style={[styles.fieldHint, styles.inputHint]}
                      >
                        One sentence is enough · {instruction.length}/
                        {INSTRUCTION_MAX_LENGTH}
                      </Text>
                      <Pressable
                        accessibilityHint="Creates a reviewable AI organization preview."
                        accessibilityLabel="Send instruction"
                        accessibilityRole="button"
                        accessibilityState={{
                          disabled:
                            !normalizedInstruction || initialPreviewTooLarge,
                        }}
                        disabled={
                          !normalizedInstruction || initialPreviewTooLarge
                        }
                        hitSlop={4}
                        onPress={() => void runInitialPreview()}
                        style={[
                          styles.sendButton,
                          !normalizedInstruction || initialPreviewTooLarge
                            ? styles.sendButtonDisabled
                            : null,
                        ]}
                        testID="library-collection-send"
                      >
                        <Send color={colorTokens.text.inverse} size={17} />
                      </Pressable>
                    </View>
                  </View>

                  <View
                    style={styles.quickReplies}
                    testID="library-collection-quick-replies"
                  >
                    {INSTRUCTION_EXAMPLES.map((example, index) => {
                      const selected = instruction === example.instruction;
                      return (
                        <Pressable
                          key={example.label}
                          accessibilityHint={`Fills: ${example.instruction}`}
                          accessibilityLabel={example.label}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          onPress={() => setInstruction(example.instruction)}
                          android_ripple={{ color: colorTokens.surface.subtle }}
                          style={[
                            styles.quickReply,
                            selected ? styles.quickReplySelected : null,
                          ]}
                          testID={`library-collection-quick-reply-${index}`}
                        >
                          <Text
                            style={[
                              styles.quickReplyText,
                              selected ? styles.quickReplyTextSelected : null,
                            ]}
                          >
                            {example.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  <View style={styles.privacy}>
                    <Info color={colorTokens.text.muted} size={17} />
                    <Text style={styles.privacyText}>
                      AI receives book metadata such as title, author, summary,
                      language, format, and folder label. Book contents and
                      absolute paths are not sent.
                    </Text>
                  </View>
                </View>
              )}
            </ScrollView>

            {footer ? (
              <View
                style={styles.footer}
                testID="library-collection-organizer-footer"
              >
                {footer}
              </View>
            ) : null}
          </KeyboardAvoidingView>
        </SafeAreaView>
      </NativeBottomSheet>
    </>
  );
}
