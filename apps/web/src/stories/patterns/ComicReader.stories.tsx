import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { message as describeMessage } from "@lumoralingo/i18n";
import {
  getVisualReaderNotice,
  type VisualReaderNotice,
} from "@lumoralingo/shared";

import {
  ComicReaderShell,
  type ComicPage,
  type FitMode,
} from "../../views/comic/ComicReaderView";
import type { ComicReaderMode } from "../../views/comic/comicReaderState";
import { PageProgressChoice } from "../../components/reading/PageProgressChoice";

const meta = {
  title: "Patterns/Web/Comic Reader",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};

const svgPage = (label: string, fill: string, accent: string) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`
    <svg xmlns="http://www.w3.org/2000/svg" width="960" height="1440" viewBox="0 0 960 1440">
      <rect width="960" height="1440" fill="${fill}"/>
      <rect x="70" y="70" width="820" height="1300" rx="36" fill="none" stroke="${accent}" stroke-width="12"/>
      <circle cx="250" cy="330" r="110" fill="${accent}" opacity="0.24"/>
      <rect x="160" y="560" width="640" height="64" rx="32" fill="${accent}" opacity="0.42"/>
      <rect x="160" y="670" width="520" height="44" rx="22" fill="${accent}" opacity="0.28"/>
      <rect x="160" y="760" width="620" height="44" rx="22" fill="${accent}" opacity="0.28"/>
      <text x="480" y="1190" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="92" font-weight="800" fill="${accent}">${label}</text>
    </svg>
  `)}`;

const pages: ComicPage[] = [
  {
    index: 0,
    assetPath: "pages/0.svg",
    imageUrl: svgPage(
      "PAGE 01",
      "var(--color-surface-inverse)",
      "var(--color-status-info-fg)",
    ),
    width: 960,
    height: 1440,
    alt: "Mock comic page one",
  },
  {
    index: 1,
    assetPath: "pages/1.svg",
    imageUrl: svgPage(
      "PAGE 02",
      "var(--color-action-primary-bg)",
      "var(--color-action-secondary-bg)",
    ),
    width: 960,
    height: 1440,
    alt: "Mock comic page two",
  },
  {
    index: 2,
    assetPath: "pages/2.svg",
    imageUrl: svgPage(
      "PAGE 03",
      "var(--color-status-success-container)",
      "var(--color-status-success-fg)",
    ),
    width: 960,
    height: 1440,
    alt: "Mock comic page three",
  },
];

interface ControlledComicShellProps {
  mode?: ComicReaderMode;
  fit?: FitMode;
  imageError?: boolean;
  notice?: VisualReaderNotice | null;
}

function ControlledComicShell({
  mode = "paged",
  fit = "page",
  imageError = false,
  notice = null,
}: ControlledComicShellProps) {
  const [currentPage, setCurrentPage] = useState(1);
  const [readerMode, setReaderMode] = useState<ComicReaderMode>(mode);
  const [fitMode, setFitMode] = useState<FitMode>(fit);
  const [hasImageError, setHasImageError] = useState(imageError);
  const [readerNotice, setReaderNotice] = useState(notice);
  const loadedPageIndexes = new Set(pages.map((_, index) => index));

  return (
    <ComicReaderShell
      title="Moonlit Grammar Club"
      pages={pages}
      sourceId="comic:storybook:0"
      currentPage={currentPage}
      readerMode={readerMode}
      fitMode={fitMode}
      loading={false}
      error={null}
      readerNotice={readerNotice}
      onRetryLoad={() => setReaderNotice(null)}
      imageError={hasImageError}
      scrollLoadedPageIndexes={loadedPageIndexes}
      getPageImageUrl={(page) => page.imageUrl || ""}
      onBack={noop}
      onBackToLibrary={noop}
      onChangeReaderMode={setReaderMode}
      onChangeFitMode={setFitMode}
      onGoToPage={(pageIndex) => {
        setHasImageError(false);
        setCurrentPage(Math.max(0, Math.min(pages.length - 1, pageIndex)));
      }}
      onSeekRatio={(ratio) => {
        const bounded = Math.max(0, Math.min(0.999, ratio));
        setCurrentPage(Math.floor(bounded * pages.length));
      }}
      onRetryImage={() => setHasImageError(false)}
      onImageError={() => setHasImageError(true)}
    />
  );
}

export const PagedReaderFitPage: Story = {
  render: () => <ControlledComicShell mode="paged" fit="page" />,
};

export const ImageError: Story = {
  render: () => <ControlledComicShell mode="paged" fit="page" imageError />,
};

export const ResumePending: Story = {
  render: () => (
    <ControlledComicShell
      notice={getVisualReaderNotice({
        sourceType: "comic",
        resumeReady: false,
      })}
    />
  ),
};

export const RefreshFailed: Story = {
  render: () => (
    <ControlledComicShell
      notice={getVisualReaderNotice({
        sourceType: "comic",
        resumeReady: true,
        refreshFailed: true,
      })}
    />
  ),
};

export const LocalSaveFailed: Story = {
  render: () => (
    <ControlledComicShell
      notice={getVisualReaderNotice({
        sourceType: "comic",
        resumeReady: true,
        localSaveFailed: true,
      })}
    />
  ),
};

export const DifferentDevicePositions: Story = {
  render: () => (
    <>
      <ControlledComicShell />
      <PageProgressChoice
        conflict={{ localPage: 1, remotePage: 2 }}
        onChoose={async () => undefined}
      />
    </>
  ),
};

export const ScrollReader: Story = {
  render: () => <ControlledComicShell mode="scroll" fit="page" />,
};

export const UnreadableShell: Story = {
  render: () => (
    <ComicReaderShell
      title="Empty Archive"
      pages={[]}
      sourceId="comic:empty:0"
      currentPage={0}
      readerMode="paged"
      fitMode="page"
      loading={false}
      error={null}
      imageError={false}
      onBack={noop}
      onBackToLibrary={noop}
      onChangeReaderMode={noop}
      onChangeFitMode={noop}
      onGoToPage={noop}
      onSeekRatio={noop}
      onRetryImage={noop}
      onImageError={noop}
    />
  ),
};

export const LoadingShell: Story = {
  render: () => (
    <ComicReaderShell
      title="Loading Comic"
      pages={pages}
      sourceId="comic:loading:0"
      currentPage={0}
      readerMode="paged"
      fitMode="page"
      loading
      error={null}
      imageError={false}
      getPageImageUrl={(page) => page.imageUrl || ""}
      onBack={noop}
      onBackToLibrary={noop}
      onChangeReaderMode={noop}
      onChangeFitMode={noop}
      onGoToPage={noop}
      onSeekRatio={noop}
      onRetryImage={noop}
      onImageError={noop}
    />
  ),
};

export const ErrorShell: Story = {
  render: () => (
    <ComicReaderShell
      title="Broken Comic"
      pages={pages}
      sourceId="comic:error:0"
      currentPage={0}
      readerMode="paged"
      fitMode="page"
      loading={false}
      error={describeMessage("content:comic.openFailed")}
      imageError={false}
      getPageImageUrl={(page) => page.imageUrl || ""}
      onBack={noop}
      onBackToLibrary={noop}
      onChangeReaderMode={noop}
      onChangeFitMode={noop}
      onGoToPage={noop}
      onSeekRatio={noop}
      onRetryImage={noop}
      onImageError={noop}
    />
  ),
};
