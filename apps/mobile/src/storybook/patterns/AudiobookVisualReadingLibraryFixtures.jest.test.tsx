import React from "react";
import { screen } from "@testing-library/react-native";

import {
  renderWithProviders as render,
  setupUser,
} from "../../test/renderWithProviders";
import {
  Error as AudiobookError,
  FilteredEmptyLight,
  PlayingBookLight,
  ResolvingBookLight,
} from "./AudiobookLibrary.stories";
import { OcrFailedLight, OcrQueuedLight } from "./VisualReadingLibrary.stories";

jest.mock("../../lib/mobileHaptics", () => ({
  playMobileHaptic: jest.fn(),
}));
jest.mock("../../components/CachedCoverImage", () => ({
  CachedCoverImage: require("expo-image").Image,
}));
jest.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => value || undefined,
  isProtectedAssetUrl: () => false,
}));
jest.mock("lucide-react-native", () => ({
  AlertTriangle: () => null,
  BookOpen: () => null,
  FileText: () => null,
  Headphones: () => null,
  Images: () => null,
  MoreHorizontal: () => null,
  Pause: () => null,
  Play: () => null,
  Plus: () => null,
  Radio: () => null,
  RefreshCw: () => null,
  ScanText: () => null,
  Search: () => null,
  Trash2: () => null,
  X: () => null,
}));

const resetPreview = () =>
  screen.getByRole("button", { name: "Reset preview" });
const audiobookTitle = "English Listening Field Notes";
const playAudiobook = () =>
  screen.getByRole("button", {
    name: `Play Remote server audiobook ${audiobookTitle}`,
  });
const openAudiobook = () =>
  screen.getByRole("button", { name: `Open audiobook ${audiobookTitle}` });

it("clears the filtered-empty fixture locally and restores it with Reset", async () => {
  const user = setupUser();
  render(<FilteredEmptyLight.render />);

  expect(screen.getByText("No matching audiobooks")).toBeVisible();
  await user.press(screen.getByRole("button", { name: "Show all items" }));
  expect(screen.queryByText("No matching audiobooks")).toBeNull();
  expect(screen.getByLabelText("Search audiobooks")).toHaveDisplayValue("");
  expect(openAudiobook()).toBeVisible();

  await user.press(resetPreview());
  expect(screen.getByText("No matching audiobooks")).toBeVisible();
  expect(screen.getByLabelText("Search audiobooks")).toHaveDisplayValue(
    "Ocean voyage",
  );
});

it("recovers the audiobook load error locally and can replay the failure", async () => {
  const user = setupUser();
  render(<AudiobookError.render />);

  expect(screen.getByText("Audiobooks unavailable")).toBeVisible();
  await user.press(screen.getByRole("button", { name: "Try again" }));
  expect(screen.queryByText("Audiobooks unavailable")).toBeNull();
  expect(openAudiobook()).toBeVisible();

  await user.press(resetPreview());
  expect(screen.getByText("Audiobooks unavailable")).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
});

it("keeps resolving play and metadata disabled while the local cover menu remains usable", async () => {
  const user = setupUser();
  render(<ResolvingBookLight.render />);

  expect(playAudiobook()).toBeDisabled();
  expect(openAudiobook()).toBeDisabled();
  await user.press(playAudiobook());
  expect(playAudiobook()).toBeDisabled();

  await user.press(
    screen.getByRole("button", {
      name: `More options for ${audiobookTitle}`,
    }),
  );
  await user.press(
    screen.getByRole("button", {
      name: `Unsubscribe from ${audiobookTitle}`,
    }),
  );
  expect(
    screen.queryByRole("button", { name: `Open audiobook ${audiobookTitle}` }),
  ).toBeNull();

  await user.press(resetPreview());
  expect(openAudiobook()).toBeDisabled();
  expect(
    screen.queryByRole("button", {
      name: `Unsubscribe from ${audiobookTitle}`,
    }),
  ).toBeNull();
  await user.press(
    screen.getByRole("button", {
      name: `More options for ${audiobookTitle}`,
    }),
  );
  expect(
    screen.getByRole("button", {
      name: `Unsubscribe from ${audiobookTitle}`,
    }),
  ).toBeEnabled();
});

it("toggles the playing fixture locally and resets its original active book", async () => {
  const user = setupUser();
  render(<PlayingBookLight.render />);

  await user.press(screen.getByRole("button", { name: "Pause audiobook" }));
  expect(playAudiobook()).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Pause audiobook" })).toBeNull();

  await user.press(resetPreview());
  expect(screen.getByRole("button", { name: "Pause audiobook" })).toBeVisible();
});

it("recovers all-failed OCR through Scan and resets both the badge and actual menu", async () => {
  const user = setupUser();
  const view = render(<OcrFailedLight.render />);
  const openOptions = () =>
    screen.getByRole("button", { name: "More options for Completed Reader" });
  const scan = () =>
    screen.getByRole("button", { name: "Start OCR for Completed Reader" });

  expect(screen.getByText("OCR failed")).toBeVisible();
  await user.press(openOptions());
  await user.press(scan());
  expect(screen.queryByText("OCR failed")).toBeNull();
  expect(screen.getByText("OCR ready")).toBeVisible();
  expect(screen.queryByLabelText("Start OCR for Completed Reader")).toBeNull();

  await user.press(openOptions());
  expect(scan()).toBeEnabled();
  await user.press(resetPreview());
  expect(screen.getByText("OCR failed")).toBeVisible();
  expect(screen.queryByLabelText("Start OCR for Completed Reader")).toBeNull();
  await user.press(openOptions());
  await user.press(scan());
  expect(screen.getByText("OCR ready")).toBeVisible();

  view.unmount();
  render(<OcrFailedLight.render />);
  expect(screen.getByText("OCR failed")).toBeVisible();
});

it("keeps queued OCR observable and does not let Scan bypass the busy state", async () => {
  const user = setupUser();
  render(<OcrQueuedLight.render />);

  expect(screen.getByText("OCR queued")).toBeVisible();
  await user.press(
    screen.getByRole("button", { name: "More options for Quiet City Frames" }),
  );
  const scan = screen.getByRole("button", {
    name: "Start OCR for Quiet City Frames",
  });
  expect(scan).toBeDisabled();
  await user.press(scan);
  expect(screen.getByText("OCR queued")).toBeVisible();
  expect(screen.queryByText("OCR ready")).toBeNull();

  await user.press(resetPreview());
  expect(screen.getByText("OCR queued")).toBeVisible();
  expect(screen.queryByLabelText("Start OCR for Quiet City Frames")).toBeNull();
});
