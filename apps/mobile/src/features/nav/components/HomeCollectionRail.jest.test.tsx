import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  userEvent,
} from "@testing-library/react-native";
import { I18nManager, StyleSheet, Text, View } from "react-native";
import type { ViewProps } from "react-native";
import { createI18nRuntime, type I18nRuntime } from "@lumoralingo/i18n";
import { I18nProvider, useI18n } from "@lumoralingo/i18n/react";
import type { LegendListProps } from "@legendapp/list/react-native";

import { MobileThemeScope } from "../../../theme/MobileThemeScope";
import type { SourceCard } from "../navTypes";
import { HomeCollectionRail } from "./HomeCollectionRail";

let mockListProps: LegendListProps<SourceCard> | undefined;

// Yoga does not measure recycler cells in Jest. This native-renderer seam
// mounts only two slots and forwards real scroll/layout callbacks; it does not
// emulate LegendList's recycler or prove native RTL geometry/paint. The tests
// guard the production direction, data, key and size contract handed to it.
jest.mock("@legendapp/list/react-native", () => {
  const { createElement: renderNative, useState } =
    require("react") as typeof import("react");
  const { ScrollView, View } =
    require("react-native") as typeof import("react-native");
  return {
    LegendList: (props: LegendListProps<SourceCard>) => {
      mockListProps = props;
      const [start, setStart] = useState(0);
      const data = props.data ?? [];
      return renderNative(
        ScrollView,
        {
          horizontal: props.horizontal,
          style: props.style,
          contentContainerStyle: props.contentContainerStyle,
          testID: props.testID,
          onLayout: props.onLayout,
          onContentSizeChange: props.onContentSizeChange,
          onTouchCancel: props.onTouchCancel,
          onScroll: (event) => {
            props.onScroll?.(event);
            setStart(
              Math.max(
                0,
                Math.min(
                  data.length - 1,
                  Math.floor(
                    event.nativeEvent.contentOffset.x /
                      props.estimatedItemSize!,
                  ),
                ),
              ),
            );
          },
        },
        data.slice(start, start + 2).map((item, offset) => {
          const index = start + offset;
          const key = props.keyExtractor!(item, index);
          return renderNative(
            View,
            { key, testID: `native-rail-slot-${key}` },
            props.renderItem!({
              item,
              index,
              data,
              extraData: props.extraData,
              type: "source-card",
            }),
          );
        }),
      );
    },
  };
});
jest.mock("react-native-gesture-handler", () => ({
  ...jest.requireActual("react-native-gesture-handler"),
  GestureDetector: ({ children }: { children: React.ReactNode }) => children,
}));
// Only native glyph paint is stubbed; CoverCard/GeneratedCover and the real
// locale/theme/admission/staged-preview owners remain mounted.
jest.mock("lucide-react-native", () => ({
  ArrowLeft: () => null,
  ArrowRight: () => null,
  ChevronLeft: () => null,
  ChevronRight: () => null,
  BookOpen: () => null,
  FileText: () => null,
  Headphones: () => null,
  Images: () => null,
  Radio: () => null,
}));

const nativeDirection = Object.getOwnPropertyDescriptor(I18nManager, "isRTL")!;
const locales = ["en-US", "ar-SA"] as const;
type Locale = (typeof locales)[number];
let runtimes: Record<Locale, I18nRuntime>;
const resolveRenderCoverUri = (uri?: string | null) => uri ?? null;

function sourcesForRail(): SourceCard[] {
  return Array.from({ length: 148 }, (_, index) => ({
    id: `epub:book-${index + 1}:0`,
    itemId: `book-${index + 1}`,
    sourceType: "epub",
    collectionId: "reading",
    title: `English learning book ${index + 1}`,
    subtitle: `Chapter ${index + 1}`,
    summary: `Original English material ${index + 1}`,
    stat: `${index + 1}`,
    coverGlyph: "B",
    toneIndex: index % 4,
  }));
}

function LocaleHost({ children }: { children: React.ReactNode }) {
  const { direction, t } = useI18n();
  return (
    <View testID="rail-locale-host" style={{ direction }}>
      <Text testID="rail-locale-header">
        {t("sources:library.generatedCover.kinds.book")}
      </Text>
      {children}
    </View>
  );
}

function rail(
  locale: Locale,
  sources: SourceCard[],
  onOpenSource: (source: SourceCard) => void,
  sourceCardWidth = 180,
) {
  Object.defineProperty(I18nManager, "isRTL", {
    configurable: true,
    value: locale === "ar-SA",
  });
  return (
    <I18nProvider runtime={runtimes[locale]}>
      <MobileThemeScope theme={locale === "ar-SA" ? "dark" : "light"}>
        <LocaleHost>
          <HomeCollectionRail
            collectionId="reading"
            imageAuthToken={null}
            onEnterCollection={() => undefined}
            onOpenSource={onOpenSource}
            resolveRenderCoverUri={resolveRenderCoverUri}
            sourceCardWidth={sourceCardWidth}
            sources={sources}
          />
        </LocaleHost>
      </MobileThemeScope>
    </I18nProvider>
  );
}

function listProps() {
  if (!mockListProps) throw new Error("Home rail did not mount LegendList");
  return mockListProps;
}

async function layoutRail() {
  fireEvent(
    screen.getByTestId("mobile-home-collection-rail-reading"),
    "layout",
    {
      nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 228 } },
    },
  );
  await act(async () => {
    await jest.advanceTimersByTimeAsync(100);
  });
}

beforeAll(async () => {
  const [english, arabic] = await Promise.all(
    locales.map((locale) => createI18nRuntime({ locale })),
  );
  runtimes = { "en-US": english, "ar-SA": arabic };
});

beforeEach(() => {
  mockListProps = undefined;
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
  Object.defineProperty(I18nManager, "isRTL", nativeDirection);
});

describe.each(locales)("HomeCollectionRail inside %s UI", (locale) => {
  it("isolates the native shell/list/content as LTR without changing host direction or geometry", async () => {
    const sources = sourcesForRail();
    const open = jest.fn();
    const view = render(rail(locale, sources, open));
    await layoutRail();

    expect(I18nManager.isRTL).toBe(locale === "ar-SA");
    expect(screen.getByTestId("rail-locale-host")).toHaveStyle({
      direction: locale === "ar-SA" ? "rtl" : "ltr",
    });
    expect(screen.getByTestId("rail-locale-header")).toHaveTextContent(
      locale === "ar-SA" ? "كتاب" : "Book",
    );
    expect(
      screen.getByTestId("mobile-home-collection-rail-shell-reading"),
    ).toHaveStyle({ direction: "ltr" });
    const list = screen.getByTestId("mobile-home-collection-rail-reading");
    expect(list).toHaveStyle({ direction: "ltr", height: 228, marginTop: 16 });
    expect(listProps().rtl).toBe(false);
    expect(StyleSheet.flatten(listProps().contentContainerStyle)).toMatchObject(
      {
        direction: "ltr",
        paddingStart: 0,
        paddingEnd: 20,
      },
    );
    expect(listProps().estimatedItemSize).toBe(124);
    const row = listProps().renderItem!({
      item: sources[0],
      index: 0,
      data: sources,
      extraData: listProps().extraData,
      type: "source-card",
    }) as React.ReactElement<{ style: ViewProps["style"] }>;
    expect(StyleSheet.flatten(row.props.style)).toEqual({ width: 112 });

    view.rerender(rail(locale, sources, open, 110));
    expect(listProps().estimatedItemSize).toBe(106);
    expect(StyleSheet.flatten(listProps().style)).toMatchObject({
      direction: "ltr",
      height: 201,
    });
    expect(listProps().rtl).toBe(false);
    expect(screen.getByTestId("rail-locale-host")).toHaveStyle({
      direction: locale === "ar-SA" ? "rtl" : "ltr",
    });
  });

  it("preserves the full source array, horizontal recycling and position-owned keys across a shuffle", async () => {
    const sources = sourcesForRail();
    const open = jest.fn();
    const view = render(rail(locale, sources, open));
    await layoutRail();
    const list = screen.getByTestId("mobile-home-collection-rail-reading");
    const firstSlot = screen.getByTestId("native-rail-slot-0");
    const before = listProps();
    expect(before.data).toBe(sources);
    expect(before.data).toHaveLength(148);
    expect(before.horizontal).toBe(true);
    expect(before.recycleItems).toBe(true);
    expect(before.maintainVisibleContentPosition).toBe(false);
    expect(before.drawDistance).toBe(160);
    expect(before.showsHorizontalScrollIndicator).toBe(false);
    expect(before.scrollEventThrottle).toBe(16);
    expect(
      sources.map((source, index) => before.keyExtractor!(source, index)),
    ).toEqual(sources.map((_, index) => String(index)));

    const shuffled = [...sources].reverse();
    view.rerender(rail(locale, shuffled, open));
    expect(listProps().data).toBe(shuffled);
    expect(listProps().data).toHaveLength(148);
    expect(listProps().keyExtractor).toBe(before.keyExtractor);
    expect(
      shuffled.map((source, index) => listProps().keyExtractor!(source, index)),
    ).toEqual(sources.map((_, index) => String(index)));
    expect(screen.getByTestId("mobile-home-collection-rail-reading")).toBe(
      list,
    );
    expect(screen.getByTestId("native-rail-slot-0")).toBe(firstSlot);
    expect(listProps().rtl).toBe(false);
  });

  it("keeps English material reachable in a bounded horizontal window and opens the exact source with the current callback", async () => {
    const sources = sourcesForRail();
    const open = jest.fn();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const view = render(rail(locale, sources, open));
    await layoutRail();
    const label = (source: SourceCard) =>
      runtimes[locale].t("navigation:dashboard.a11y.openSource", {
        title: source.title,
      });
    const first = screen.getByRole("button", { name: label(sources[0]) });
    expect(first).toBeVisible();
    expect(screen.getAllByRole("button").length).toBeLessThan(sources.length);
    expect(
      screen.queryByRole("button", { name: label(sources[31]) }),
    ).toBeNull();
    await user.press(first);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0]).toBe(sources[0]);

    const latestOpen = jest.fn();
    view.rerender(rail(locale, sources, latestOpen));
    fireEvent.scroll(
      screen.getByTestId("mobile-home-collection-rail-reading"),
      {
        nativeEvent: {
          contentOffset: { x: 31 * 124, y: 0 },
          contentSize: { width: 148 * 124 + 20, height: 228 },
          layoutMeasurement: { width: 390, height: 228 },
        },
      },
    );
    await act(async () => {
      await jest.advanceTimersByTimeAsync(100);
    });
    await user.press(screen.getByRole("button", { name: label(sources[31]) }));
    expect(latestOpen).toHaveBeenCalledTimes(1);
    expect(latestOpen.mock.calls[0][0]).toBe(sources[31]);
    expect(open).toHaveBeenCalledTimes(1);
    expect(listProps().data).toBe(sources);
    expect(listProps().rtl).toBe(false);
    expect(screen.getAllByRole("button").length).toBeLessThan(sources.length);
  });
});
