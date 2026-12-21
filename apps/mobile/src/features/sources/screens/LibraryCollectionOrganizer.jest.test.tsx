import React from "react";
import {
  AccessibilityInfo,
  Dimensions,
  Pressable,
  StyleSheet,
} from "react-native";
import { cssInterop } from "nativewind";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import {
  ApiError,
  type LibraryCollectionAIApplyResponse,
  type LibraryCollectionAIPendingPreviewResponse,
  type LibraryCollectionAIPreviewResponse,
  type LocalSourceLibrarySource,
} from "@lumoralingo/api";

import { colorTokensByTheme } from "../../../styles/tokens";
import { LibraryCollectionOrganizer } from "./LibraryCollectionOrganizer";

const mockPush = jest.fn();
let mockLibraryPermission = true;
jest.mock("../../ai-consent/useAiPermissions", () => ({
  useAiFeaturePermission: () => ({
    allowed: mockLibraryPermission,
    canUse: () => mockLibraryPermission,
    request: async () => mockLibraryPermission,
  }),
}));

beforeAll(() => {
  cssInterop(Pressable, { className: "style" });
});

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush }),
}));

jest.mock("react-native-gesture-handler", () =>
  require("../../../test/reactNativeGestureHandlerMock"),
);

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 32, right: 0, bottom: 24, left: 0 }),
}));

jest.mock("lucide-react-native", () => ({
  Check: () => null,
  ChevronDown: () => null,
  ChevronUp: () => null,
  Send: () => null,
  Settings: () => null,
  WandSparkles: () => null,
  X: () => null,
}));

const source = (
  overrides: Partial<LocalSourceLibrarySource> = {},
): LocalSourceLibrarySource => ({
  source_db_id: 1,
  source_id: "builtin:reading:local",
  source_type: "reading",
  title: "Reading Library",
  item_count: 3,
  items: [
    {
      item_db_id: 101,
      item_id: "book-a",
      title: "Book A",
      item_type: "book",
      mode_capabilities: { reading: "native" },
    },
  ],
  ...overrides,
});

const initialPreview: LibraryCollectionAIPreviewResponse = {
  schema_version: "1.0",
  source_id: "builtin:reading:local",
  instruction: "Group by topic",
  inventory_fingerprint: "inventory-v1",
  quality: {
    status: "degraded",
    checked_item_count: 3,
    fallback_item_count: 1,
    fallback_item_ids: ["book-c"],
    warnings: ["One uncertain book was kept unclassified."],
  },
  collections: [
    {
      candidate_key: "candidate:technology",
      title: "Technology",
      summary: "Software and computing",
      item_ids: ["book-a", "book-b"],
      item_count: 2,
      items: [
        { item_id: "book-a", title: "Book A" },
        { item_id: "book-b", title: "Book B" },
      ],
    },
  ],
  unclassified_items: [{ item_id: "book-c", title: "Book C" }],
};

const pendingPreview: LibraryCollectionAIPendingPreviewResponse = {
  schema_version: "1.0",
  source_id: "builtin:reading:local",
  instruction: "Group by topic",
  inventory_fingerprint: "inventory-v2",
  collection_fingerprint: "collections-v1",
  pending_item_count: 3,
  quality: {
    status: "verified",
    checked_item_count: 3,
    fallback_item_count: 1,
    fallback_item_ids: ["book-c"],
    warnings: [],
  },
  existing_collections: [
    {
      collection_key: "intent:technology",
      title: "Technology",
      summary: "Software and computing",
      item_ids: ["book-a"],
      item_count: 1,
      items: [{ item_id: "book-a", title: "Book A" }],
    },
  ],
  proposed_collections: [
    {
      candidate_key: "candidate:fiction",
      title: "Fiction",
      summary: "Fiction books",
      item_ids: ["book-b"],
      item_count: 1,
      items: [{ item_id: "book-b", title: "Book B" }],
    },
  ],
  unclassified_items: [{ item_id: "book-c", title: "Book C" }],
};

const applyResponse: LibraryCollectionAIApplyResponse = {
  schema_version: "1.0",
  source_id: "builtin:reading:local",
  inventory_fingerprint: "inventory-v2",
  collections: [
    {
      collection_db_id: 10,
      collection_key: "intent:technology",
      title: "Technology",
      item_count: 2,
      origin: "intent_llm",
      pinned_home: false,
      match_rules: { item_ids: ["book-a", "book-b"] },
    },
  ],
  unclassified_item_count: 1,
  classification_status: {
    status: "classified",
    pending_item_count: 0,
  },
};

const createClient = () => ({
  applyLibraryCollectionAI: jest.fn(),
  applyPendingLibraryCollectionAI: jest.fn(),
  previewLibraryCollectionAI: jest.fn(),
  previewPendingLibraryCollectionAI: jest.fn(),
});

describe("LibraryCollectionOrganizer", () => {
  beforeEach(() => {
    mockPush.mockReset();
    mockLibraryPermission = true;
    jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("keeps the organizer available but sends no preview on Not now", async () => {
    mockLibraryPermission = false;
    const client = createClient();
    render(
      <LibraryCollectionOrganizer
        client={client}
        source={source()}
        onApplied={jest.fn()}
      />,
    );
    await fireEvent.press(screen.getByLabelText("Organize with AI"));
    await fireEvent.press(
      screen.getByRole("button", { name: "Topic & series" }),
    );
    await fireEvent.press(
      screen.getByRole("button", { name: "Send instruction" }),
    );
    expect(client.previewLibraryCollectionAI).not.toHaveBeenCalled();
    expect(client.previewPendingLibraryCollectionAI).not.toHaveBeenCalled();
  });

  it.each([
    ["visual-reading", "Comics", "Series & genre"],
    ["audiobook", "Audio", "Author & topic"],
  ] as const)(
    "organizes the %s shelf with matching copy and source identity",
    async (sourceType, label, example) => {
      const client = createClient();
      const sourceId = `builtin:${sourceType}:local`;
      client.previewLibraryCollectionAI.mockResolvedValue({
        ...initialPreview,
        source_id: sourceId,
      });
      client.applyLibraryCollectionAI.mockResolvedValue({
        ...applyResponse,
        source_id: sourceId,
      });
      const onApplied = jest.fn();
      render(
        <LibraryCollectionOrganizer
          client={client}
          source={source({ source_id: sourceId, source_type: sourceType })}
          onApplied={onApplied}
        />,
      );
      fireEvent.press(screen.getByLabelText("Organize with AI"));
      expect(screen.getByText(`${label}: organize with AI`)).toBeTruthy();
      expect(screen.queryByText("Book type")).toBeNull();
      fireEvent.press(screen.getByRole("button", { name: example }));
      fireEvent.press(screen.getByRole("button", { name: "Send instruction" }));
      await screen.findByText("Technology");
      expect(client.previewLibraryCollectionAI).toHaveBeenCalledWith(
        expect.objectContaining({ source_id: sourceId }),
        expect.any(AbortSignal),
        expect.any(Function),
      );
      fireEvent.press(
        screen.getByRole("button", { name: "Apply collections" }),
      );
      await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
      expect(client.applyLibraryCollectionAI).toHaveBeenCalledWith(
        expect.objectContaining({ source_id: sourceId }),
        expect.any(AbortSignal),
        expect.any(Function),
      );
    },
  );

  it("retires an in-flight preview when the selected shelf changes", async () => {
    const client = createClient();
    let finish!: (value: LibraryCollectionAIPreviewResponse) => void;
    client.previewLibraryCollectionAI.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const onApplied = jest.fn();
    const view = render(
      <LibraryCollectionOrganizer
        client={client}
        source={source()}
        onApplied={onApplied}
      />,
    );
    fireEvent.press(screen.getByLabelText("Organize with AI"));
    fireEvent.press(screen.getByRole("button", { name: "Topic & series" }));
    fireEvent.press(screen.getByRole("button", { name: "Send instruction" }));
    await waitFor(() =>
      expect(client.previewLibraryCollectionAI).toHaveBeenCalledTimes(1),
    );
    const signal = client.previewLibraryCollectionAI.mock
      .calls[0][1] as AbortSignal;
    view.rerender(
      <LibraryCollectionOrganizer
        client={client}
        source={source({
          source_id: "builtin:audiobook:local",
          source_type: "audiobook",
        })}
        onApplied={onApplied}
      />,
    );
    expect(signal.aborted).toBe(true);
    await act(async () => {
      finish(initialPreview);
    });
    expect(screen.queryByText("Technology")).toBeNull();
    fireEvent.press(screen.getByLabelText("Organize with AI"));
    expect(screen.getByText("Audio: organize with AI")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Send instruction" }).props
        .accessibilityState.disabled,
    ).toBe(true);
    expect(client.applyLibraryCollectionAI).not.toHaveBeenCalled();
    expect(onApplied).not.toHaveBeenCalled();
  });

  it("refines the last proposal and forgets it when the organizer closes", async () => {
    const client = createClient();
    const revised = "Use English names and cover more topics.";
    client.previewLibraryCollectionAI
      .mockResolvedValueOnce(initialPreview)
      .mockResolvedValue({ ...initialPreview, instruction: revised });
    render(
      <LibraryCollectionOrganizer
        client={client}
        onApplied={jest.fn()}
        source={source()}
      />,
    );
    fireEvent.press(screen.getByLabelText("Organize with AI"));
    fireEvent.changeText(
      screen.getByLabelText("How should this shelf be organized?"),
      "Group by topic",
    );
    fireEvent.press(screen.getByRole("button", { name: "Send instruction" }));
    expect(await screen.findByText("Technology")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Edit instruction" }));
    fireEvent.changeText(
      screen.getByLabelText("How should this shelf be organized?"),
      revised,
    );
    fireEvent.press(screen.getByRole("button", { name: "Send instruction" }));
    await waitFor(() =>
      expect(client.previewLibraryCollectionAI).toHaveBeenNthCalledWith(
        2,
        {
          source_id: "builtin:reading:local",
          instruction: revised,
          previous_preview: {
            instruction: "Group by topic",
            collections: [
              {
                title: "Technology",
                summary: "Software and computing",
                item_ids: ["book-a", "book-b"],
              },
            ],
            unclassified_item_ids: ["book-c"],
          },
        },
        expect.anything(),
        expect.any(Function),
      ),
    );
    expect(await screen.findByText("Technology")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Close dialog" }));
    fireEvent.press(screen.getByLabelText("Organize with AI"));
    fireEvent.press(screen.getByRole("button", { name: "Send instruction" }));
    await waitFor(() =>
      expect(client.previewLibraryCollectionAI).toHaveBeenNthCalledWith(
        3,
        { source_id: "builtin:reading:local", instruction: revised },
        expect.anything(),
        expect.any(Function),
      ),
    );
    expect(await screen.findByText("Technology")).toBeTruthy();
  });

  it("waits for explicit input, previews checked suggestions, and applies them", async () => {
    const client = createClient();
    const onApplied = jest.fn().mockResolvedValue(undefined);
    client.previewLibraryCollectionAI.mockResolvedValue(initialPreview);
    client.applyLibraryCollectionAI.mockResolvedValue(applyResponse);

    render(
      <LibraryCollectionOrganizer
        client={client}
        onApplied={onApplied}
        source={source()}
      />,
    );

    expect(client.previewLibraryCollectionAI).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Organize with AI")).toHaveStyle({
      height: 34,
      width: 34,
      alignItems: "center",
      justifyContent: "center",
    });
    expect(screen.getByLabelText("Organize with AI").props.hitSlop).toBe(8);
    fireEvent.press(screen.getByLabelText("Organize with AI"));
    expect(screen.getByText("Books: organize with AI")).toBeTruthy();
    const closeButton = screen.getByRole("button", { name: "Close dialog" });
    expect(typeof closeButton.props.style).not.toBe("function");
    expect(StyleSheet.flatten(closeButton.props.style)).toMatchObject({
      height: 40,
      width: 40,
    });
    const sheetStyle = StyleSheet.flatten(
      screen.getByTestId("library-collection-organizer-sheet").props.style,
    );
    expect(sheetStyle.maxHeight).toBeCloseTo(
      Dimensions.get("window").height * 0.85,
    );
    expect(sheetStyle.height).toBeUndefined();
    expect(
      screen.queryByTestId("library-collection-organizer-footer"),
    ).toBeNull();
    const sendButton = screen.getByRole("button", {
      name: "Send instruction",
    });
    expect(
      screen.getByTestId("library-collection-organizer-backdrop"),
    ).toBeEnabled();
    expect(sendButton.props.accessibilityState).toEqual({ disabled: true });
    expect(StyleSheet.flatten(sendButton.props.style)).toMatchObject({
      backgroundColor: colorTokensByTheme.light.action.secondaryBg,
      borderRadius: 10,
      height: 34,
      width: 34,
    });
    expect(StyleSheet.flatten(sendButton.props.style).opacity).toBeUndefined();
    expect(screen.queryByText("Send")).toBeNull();
    expect(screen.queryByText("Quick examples")).toBeNull();
    expect(screen.queryByText(/AI receives catalog metadata/)).toBeNull();
    expect(
      StyleSheet.flatten(
        screen.getByTestId("library-collection-quick-replies").props.style,
      ),
    ).toMatchObject({ flexDirection: "row", flexWrap: "wrap" });

    const quickReplies = screen.getAllByTestId(
      /library-collection-quick-reply-/,
    );
    expect(quickReplies).toHaveLength(3);
    expect(screen.getByText("Topic & series")).toBeTruthy();
    expect(screen.getByText("English level")).toBeTruthy();
    expect(screen.getByText("Book type")).toBeTruthy();
    expect(
      screen.queryByText(
        "Group by topic, and keep books from the same series together.",
      ),
    ).toBeNull();
    for (const quickReply of quickReplies) {
      expect(typeof quickReply.props.style).not.toBe("function");
      expect(StyleSheet.flatten(quickReply.props.style)).toMatchObject({
        borderRadius: 999,
        borderWidth: 1,
        minHeight: 38,
      });
    }

    const exampleQuickReply = screen.getByRole("button", {
      name: "Topic & series",
    });
    expect(exampleQuickReply.props.accessibilityHint).toBe(
      "Fills: Group by topic, and keep books from the same series together.",
    );
    expect(exampleQuickReply.props.accessibilityState).toEqual({
      selected: false,
    });
    fireEvent.press(exampleQuickReply);
    const instructionInput = screen.getByLabelText(
      "How should this shelf be organized?",
    );
    expect(instructionInput.props.value).toBe(
      "Group by topic, and keep books from the same series together.",
    );
    expect(exampleQuickReply.props.accessibilityState).toEqual({
      selected: true,
    });
    expect(sendButton.props.accessibilityState).toEqual({ disabled: false });
    expect(StyleSheet.flatten(sendButton.props.style)).toMatchObject({
      backgroundColor: colorTokensByTheme.light.action.primaryBg,
      borderRadius: 10,
      height: 34,
      width: 34,
    });
    expect(StyleSheet.flatten(sendButton.props.style).opacity).toBeUndefined();

    fireEvent.changeText(instructionInput, "  Group by topic  ");
    fireEvent.press(sendButton);

    await waitFor(() => {
      expect(client.previewLibraryCollectionAI).toHaveBeenCalledWith(
        {
          source_id: "builtin:reading:local",
          instruction: "Group by topic",
        },
        expect.anything(),
        expect.any(Function),
      );
    });
    expect(
      await screen.findByText(/1 collection.*2 categorized.*1 unclassified/),
    ).toBeTruthy();
    expect(screen.queryByText("Proposed collections")).toBeNull();
    expect(
      screen.queryByText(
        "Review this structure before applying it to your shelf.",
      ),
    ).toBeNull();
    expect(
      screen.queryByText("One uncertain book was kept unclassified."),
    ).toBeNull();
    expect(screen.queryByText(/books? need(?:s)? review/)).toBeNull();
    expect(
      StyleSheet.flatten(
        screen.getByTestId("library-collection-organizer-footer").props.style,
      ),
    ).toMatchObject({
      backgroundColor: colorTokensByTheme.light.surface.card,
    });
    expect(screen.getByText("Technology")).toBeTruthy();
    expect(screen.getByText("Unclassified")).toBeTruthy();

    expect(
      screen.getByTestId("library-collection-organizer-body").props
        .nestedScrollEnabled,
    ).toBe(true);
    expect(
      screen.getByTestId("library-collection-organizer-drag-area"),
    ).toBeVisible();

    const technologyToggle = screen.getByRole("button", {
      name: "Technology, 2 items",
    });
    expect(technologyToggle.props.accessibilityState).toEqual({
      expanded: false,
    });
    expect(typeof technologyToggle.props.style).not.toBe("function");
    expect(StyleSheet.flatten(technologyToggle.props.style)).toMatchObject({
      paddingEnd: 48,
      paddingStart: 14,
      position: "relative",
    });
    expect(
      StyleSheet.flatten(
        screen.getByTestId(
          "library-collection-preview-heading-candidate:technology",
        ).props.style,
      ),
    ).toMatchObject({ flexDirection: "row" });
    expect(screen.queryByText("Software and computing")).toBeNull();
    expect(
      StyleSheet.flatten(
        screen.getByTestId(
          "library-collection-preview-chevron-candidate:technology",
        ).props.style,
      ),
    ).toMatchObject({ end: 10, position: "absolute", top: 10 });

    fireEvent.press(technologyToggle);
    expect(
      screen.getByRole("button", { name: "Technology, 2 items" }).props
        .accessibilityState,
    ).toEqual({ expanded: true });
    expect(
      screen.getByTestId(
        "library-collection-preview-chevron-candidate:technology",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Book A")).toBeTruthy();
    expect(screen.getByText("Book B")).toBeTruthy();
    expect(
      StyleSheet.flatten(
        screen.getByTestId(
          "library-collection-preview-books-candidate:technology",
        ).props.style,
      ),
    ).toMatchObject({
      backgroundColor: colorTokensByTheme.light.surface.canvas,
      borderTopWidth: StyleSheet.hairlineWidth,
    });

    const confirmButton = screen.getByRole("button", {
      name: "Apply collections",
    });
    expect(typeof confirmButton.props.style).not.toBe("function");
    expect(StyleSheet.flatten(confirmButton.props.style)).toMatchObject({
      backgroundColor: colorTokensByTheme.light.action.primaryBg,
      borderColor: colorTokensByTheme.light.action.primaryBg,
      borderWidth: 1,
      flexDirection: "row",
      flexGrow: 1,
      minHeight: 44,
    });
    fireEvent.press(confirmButton);

    await waitFor(() => {
      expect(client.applyLibraryCollectionAI).toHaveBeenCalledWith(
        {
          source_id: "builtin:reading:local",
          instruction: "Group by topic",
          inventory_fingerprint: "inventory-v1",
          collections: [
            {
              title: "Technology",
              summary: "Software and computing",
              item_ids: ["book-a", "book-b"],
            },
          ],
        },
        expect.anything(),
        expect.any(Function),
      );
      expect(onApplied).toHaveBeenCalledWith(
        "1 collection applied. 1 item remains in Unclassified.",
      );
    });
  });

  it("keeps unknown preview errors out of product copy and allows retry", async () => {
    const consoleWarn = jest
      .spyOn(console, "warn")
      .mockImplementation(() => {});
    const client = createClient();
    client.previewLibraryCollectionAI.mockRejectedValue(
      new Error("POST https://private.example/organize?token=secret failed"),
    );

    render(
      <LibraryCollectionOrganizer
        client={client}
        onApplied={jest.fn()}
        source={source()}
      />,
    );

    fireEvent.press(screen.getByLabelText("Organize with AI"));
    fireEvent.changeText(
      screen.getByLabelText("How should this shelf be organized?"),
      "Group by topic",
    );
    fireEvent.press(screen.getByRole("button", { name: "Send instruction" }));

    expect(
      await screen.findByText(
        "We couldn't organize these items. No collection changes were applied. Try again.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/private\.example/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Send instruction" }),
    ).toBeTruthy();
    expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain("secret");
    consoleWarn.mockRestore();
  });

  it("falls back to a fresh preview after a stale apply", async () => {
    const client = createClient();
    const onApplied = jest.fn();
    client.previewLibraryCollectionAI.mockResolvedValue(initialPreview);
    client.applyLibraryCollectionAI.mockRejectedValue(
      new ApiError(409, "Stale preview"),
    );

    render(
      <LibraryCollectionOrganizer
        client={client}
        onApplied={onApplied}
        source={source()}
      />,
    );

    fireEvent.press(screen.getByLabelText("Organize with AI"));
    fireEvent.changeText(
      screen.getByLabelText("How should this shelf be organized?"),
      "Group by topic",
    );
    fireEvent.press(screen.getByRole("button", { name: "Send instruction" }));
    expect(await screen.findByText("Technology")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Apply collections" }));

    expect(
      await screen.findByText(
        "The bookshelf or collection scheme changed. Create a fresh preview before applying.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByLabelText("How should this shelf be organized?"),
    ).toBeTruthy();
    expect(onApplied).not.toHaveBeenCalled();
  });

  it("reviews pending books only after a press and preserves existing memberships", async () => {
    const client = createClient();
    const onApplied = jest.fn().mockResolvedValue(undefined);
    client.previewPendingLibraryCollectionAI.mockResolvedValue(pendingPreview);
    client.applyPendingLibraryCollectionAI.mockResolvedValue(applyResponse);

    render(
      <LibraryCollectionOrganizer
        client={client}
        onApplied={onApplied}
        source={source({
          classification_status: {
            status: "awaiting_manual",
            pending_item_count: 3,
          },
          library_collections: [
            {
              collection_db_id: 10,
              collection_key: "intent:technology",
              title: "Technology",
              item_count: 2,
              origin: "intent_llm",
              pinned_home: false,
              match_rules: { item_ids: ["existing-book"] },
            },
          ],
        })}
      />,
    );

    expect(client.previewPendingLibraryCollectionAI).not.toHaveBeenCalled();
    fireEvent.press(screen.getByLabelText("Review 3 new"));

    await waitFor(() => {
      expect(client.previewPendingLibraryCollectionAI).toHaveBeenCalledWith(
        { source_id: "builtin:reading:local" },
        expect.anything(),
        expect.any(Function),
      );
    });
    expect(await screen.findByText("Join existing collection")).toBeTruthy();
    expect(screen.getByText("Create new collection")).toBeTruthy();
    expect(screen.getByText("Keep unclassified")).toBeTruthy();
    expect(screen.queryByText("Software and computing")).toBeNull();
    expect(screen.queryByText("Fiction books")).toBeNull();
    expect(screen.getByText("Update collections")).toBeVisible();
    expect(screen.queryByText("Review decisions")).toBeNull();
    expect(
      screen.queryByText("Existing collection memberships will not change."),
    ).toBeNull();
    expect(
      screen.getByTestId("library-collection-organizer-drag-area"),
    ).toBeVisible();

    expect(
      screen.getByText(
        /3 new items.*1 joining existing.*1 new collection.*1 unclassified/,
      ),
    ).toBeTruthy();

    fireEvent.press(screen.getByRole("button", { name: "Apply decisions" }));

    await waitFor(() => {
      expect(client.applyPendingLibraryCollectionAI).toHaveBeenCalledWith(
        {
          source_id: "builtin:reading:local",
          inventory_fingerprint: "inventory-v2",
          collection_fingerprint: "collections-v1",
          pending_item_ids: ["book-a", "book-b", "book-c"],
          existing_assignments: [
            {
              collection_key: "intent:technology",
              item_ids: ["book-a"],
            },
          ],
          proposed_collections: [
            {
              title: "Fiction",
              summary: "Fiction books",
              item_ids: ["book-b"],
            },
          ],
        },
        expect.anything(),
        expect.any(Function),
      );
      expect(onApplied).toHaveBeenCalledWith(
        "3 new items reviewed. 1 item remains in Unclassified.",
      );
    });
    expect(client.previewLibraryCollectionAI).not.toHaveBeenCalled();
  });
});
