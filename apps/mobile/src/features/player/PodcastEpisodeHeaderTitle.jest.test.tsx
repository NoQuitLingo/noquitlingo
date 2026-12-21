import { AccessibilityInfo, AppState, StyleSheet } from "react-native";
import { fireEvent, renderAsync, screen } from "@testing-library/react-native";

import { PodcastEpisodeHeaderTitle } from "./PodcastEpisodeHeaderTitle";

const ENGLISH_TITLE = "9 Harsh Truths No One Wants to Hear";

const track = () =>
  screen.getByTestId("podcast-header-title-track", {
    includeHiddenElements: true,
  });
const animation = () => StyleSheet.flatten(track().props.style).animationName;

const layout = (width: number) => ({
  nativeEvent: { layout: { x: 0, y: 0, width, height: 44 } },
});

beforeEach(() => {
  AppState.currentState = "active";
  jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValue(false);
});

async function renderTitle(title: string) {
  const page = await renderAsync(
    <PodcastEpisodeHeaderTitle title={title} active />,
  );
  fireEvent(screen.getByLabelText(title), "layout", layout(160));
  fireEvent(track(), "layout", layout(280));
  return page;
}

it.each([
  [ENGLISH_TITLE, -120],
  ["٩ حقائق صعبة لا أحد يريد سماعها", 120],
])(
  "reveals the end of an overflowing title in its reading direction: %s",
  async (title, translateX) => {
    await renderTitle(title);

    expect(animation()).toMatchObject({
      "0%": { transform: [{ translateX: 0 }] },
      "100%": { transform: [{ translateX }] },
    });
    expect(screen.getAllByLabelText(title)).toHaveLength(1);

    fireEvent(screen.getByLabelText(title), "layout", layout(280));
    expect(animation()).toBeUndefined();
    expect(screen.getByText(title)).toBeVisible();
    expect(screen.queryByRole("button", { name: title })).toBeNull();
  },
);

it("stops scrolling when the title is expanded for reading", async () => {
  await renderTitle(ENGLISH_TITLE);
  const titleButton = screen.getByRole("button", { name: ENGLISH_TITLE });

  fireEvent.press(titleButton);
  expect(
    screen.getByRole("button", { name: ENGLISH_TITLE, expanded: true }),
  ).toBeVisible();
  expect(screen.getByText(ENGLISH_TITLE)).not.toHaveProp("numberOfLines", 1);
  expect(animation()).toBeUndefined();

  fireEvent.press(titleButton);
  expect(animation()).toBeDefined();
});

it("stops scrolling when the player loses focus", async () => {
  const page = await renderTitle(ENGLISH_TITLE);
  expect(animation()).toBeDefined();

  await page.rerenderAsync(
    <PodcastEpisodeHeaderTitle title={ENGLISH_TITLE} active={false} />,
  );

  expect(screen.getByText(ENGLISH_TITLE)).toBeVisible();
  expect(animation()).toBeUndefined();
});
