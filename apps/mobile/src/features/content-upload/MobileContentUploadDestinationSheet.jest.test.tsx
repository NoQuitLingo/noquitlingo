import React, { useState } from "react";
import {
  act,
  render,
  screen,
  userEvent,
  within,
} from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { createI18nRuntime } from "@lumoralingo/i18n";
import { I18nProvider } from "@lumoralingo/i18n/react";
import type { ContentUploadDestinationChoice } from "@lumoralingo/shared";

import { MobileContentUploadDestinationSheet } from "./MobileContentUploadDestinationSheet";

let mockNativeDismiss: (() => void) | undefined;

// Exercise sheet content and callback forwarding, not Expo UI animation or gestures.
jest.mock("../../components/ui/NativeBottomSheet", () => {
  const ReactRuntime = jest.requireActual<typeof import("react")>("react");
  const { View } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    NativeBottomSheet: ({
      visible,
      children,
      onDismiss,
    }: {
      visible: boolean;
      children: React.ReactNode;
      onDismiss: () => void;
    }) => {
      mockNativeDismiss = onDismiss;
      return visible
        ? ReactRuntime.createElement(
            View,
            { accessibilityViewIsModal: true },
            children,
          )
        : null;
    },
  };
});

const initialMetrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 24, right: 0, bottom: 24, left: 0 },
};

const initialChoices: ContentUploadDestinationChoice[] = [
  {
    id: 1,
    name: "Story.epub",
    destinations: ["reading", "comic"],
    selected: null,
  },
  {
    id: 2,
    name: "Collection.zip",
    destinations: ["audiobook", "comic"],
    selected: null,
  },
];

function Harness({
  onConfirm,
  onCancel,
}: {
  onConfirm: (choices: readonly ContentUploadDestinationChoice[]) => void;
  onCancel: () => void;
}) {
  const [choices, setChoices] = useState(initialChoices);
  const [visible, setVisible] = useState(true);
  return visible ? (
    <MobileContentUploadDestinationSheet
      choices={choices}
      canConfirm={choices.every((choice) => choice.selected !== null)}
      onChoose={(id, destination) =>
        setChoices((current) =>
          current.map((choice) =>
            choice.id === id ? { ...choice, selected: destination } : choice,
          ),
        )
      }
      onConfirm={() => {
        onConfirm(choices);
        setVisible(false);
      }}
      onCancel={() => {
        onCancel();
        setVisible(false);
      }}
    />
  ) : null;
}

function renderSheet(element: React.ReactElement) {
  return render(element, {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <SafeAreaProvider initialMetrics={initialMetrics}>
        {children}
      </SafeAreaProvider>
    ),
  });
}

function choice(filename: string) {
  return within(screen.getByLabelText(filename));
}

describe("MobileContentUploadDestinationSheet", () => {
  beforeEach(() => {
    mockNativeDismiss = undefined;
  });

  it("keeps Add disabled until every file has an explicit destination", async () => {
    const user = userEvent.setup();
    const onConfirm = jest.fn();
    renderSheet(<Harness onConfirm={onConfirm} onCancel={jest.fn()} />);

    expect(
      screen.getByRole("header", { name: "Choose a library" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Choose where to add each file. Nothing uploads until you confirm.",
      ),
    ).toBeTruthy();
    await user.press(
      screen.getByRole("button", { name: "Add", disabled: true }),
    );
    expect(onConfirm).not.toHaveBeenCalled();

    await user.press(
      choice("Story.epub").getByRole("radio", { name: "Books" }),
    );
    expect(
      choice("Story.epub").getByRole("radio", { name: "Books", checked: true }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Add", disabled: true }),
    ).toBeTruthy();
    await user.press(
      choice("Story.epub").getByRole("radio", { name: "Comics" }),
    );
    expect(
      choice("Story.epub").getByRole("radio", {
        name: "Books",
        checked: false,
      }),
    ).toBeTruthy();
    expect(
      choice("Story.epub").getByRole("radio", {
        name: "Comics",
        checked: true,
      }),
    ).toBeTruthy();
    await user.press(
      choice("Collection.zip").getByRole("radio", { name: "Audiobooks" }),
    );
    expect(onConfirm).not.toHaveBeenCalled();

    await user.press(
      screen.getByRole("button", { name: "Add", disabled: false }),
    );
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith([
      { ...initialChoices[0], selected: "comic" },
      { ...initialChoices[1], selected: "audiobook" },
    ]);
    expect(screen.queryByText("Choose a library")).toBeNull();
  });

  it("discards the choice with Cancel rather than confirming it", async () => {
    const user = userEvent.setup();
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    renderSheet(<Harness onConfirm={onConfirm} onCancel={onCancel} />);
    await user.press(
      choice("Story.epub").getByRole("radio", { name: "Comics" }),
    );

    await user.press(screen.getByRole("button", { name: "Cancel" }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.queryByText("Choose a library")).toBeNull();
  });

  it("forwards native dismissal to cancellation without confirming", async () => {
    const user = userEvent.setup();
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    renderSheet(<Harness onConfirm={onConfirm} onCancel={onCancel} />);
    await user.press(
      choice("Story.epub").getByRole("radio", { name: "Comics" }),
    );

    expect(mockNativeDismiss).toEqual(expect.any(Function));
    act(() => mockNativeDismiss!());

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.queryByText("Choose a library")).toBeNull();
  });

  it("updates localized controls without translating filenames or losing choices", async () => {
    const user = userEvent.setup();
    const runtime = await createI18nRuntime({ locale: "en-US" });
    const onConfirm = jest.fn();
    renderSheet(
      <I18nProvider runtime={runtime}>
        <Harness onConfirm={onConfirm} onCancel={jest.fn()} />
      </I18nProvider>,
    );
    await user.press(
      choice("Story.epub").getByRole("radio", { name: "Comics" }),
    );

    await act(async () => runtime.changeLocale("zh-CN"));

    expect(
      screen.getByRole("header", {
        name: runtime.formatMessage({
          id: "sources:uploads.destination.title",
        }),
      }),
    ).toBeTruthy();
    expect(
      choice("Story.epub").getByRole("radio", {
        name: runtime.formatMessage({ id: "content:comic.title" }),
        checked: true,
      }),
    ).toBeTruthy();
    expect(screen.getByText("Collection.zip")).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: runtime.formatMessage({ id: "common:actions.add" }),
        disabled: true,
      }),
    ).toBeTruthy();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
