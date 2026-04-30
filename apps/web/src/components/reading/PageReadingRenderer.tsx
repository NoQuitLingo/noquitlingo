import type { CSSProperties } from "react";

import type { ContentBlock } from "../content/types";
import { buildContentAssetUrl } from "../../utils/mediaUrl";

interface PageReadingRendererProps {
  articleId: string;
  title: string;
  filename?: string;
  blocks: ContentBlock[];
  onImageClick: (src: string, alt?: string, caption?: string) => void;
}

function getImageAspectRatio(block: ContentBlock): CSSProperties | undefined {
  const width = Number(block.image_width ?? 0);
  const height = Number(block.image_height ?? 0);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return undefined;
  }
  return { aspectRatio: width / height };
}

export default function PageReadingRenderer({
  articleId,
  title,
  filename,
  blocks,
  onImageClick,
}: PageReadingRendererProps) {
  const imageBlocks = blocks.filter(
    (block) => block.type === "image" && Boolean(block.image_path),
  );

  return (
    <article
      data-testid="page-reading-renderer"
      className="mx-auto flex w-full max-w-5xl flex-col px-3 py-6 sm:px-6 md:px-10 md:py-10"
    >
      <header className="mb-8 rounded-2xl border border-border/70 bg-bg-surface/75 px-5 py-5 shadow-sm backdrop-blur-sm md:px-7">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <span className="rounded bg-accent-primary/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest text-accent-primary ring-1 ring-accent-primary/30">
            Image pages
          </span>
          {filename && (
            <span className="text-[10px] font-mono uppercase tracking-wider text-text-muted">
              {filename.split(".").slice(0, 2).join(" ")}
            </span>
          )}
        </div>
        <h1 className="font-serif text-3xl leading-tight text-text-primary md:text-5xl">
          {title}
        </h1>
      </header>

      {imageBlocks.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-bg-surface/60 px-6 py-16 text-center text-sm text-text-muted">
          No image pages available.
        </div>
      ) : (
        <div className="flex flex-col gap-6 md:gap-8">
          {imageBlocks.map((block, index) => {
            const src = buildContentAssetUrl(articleId, block.image_path || "");
            const pageIndex = block.page_index ?? index;
            return (
              <figure
                key={block.block_id || block.anchor_id || `${block.image_path}-${index}`}
                data-page-index={pageIndex}
                data-block-id={block.block_id}
                data-anchor-id={block.anchor_id}
                className="mx-auto w-full max-w-4xl rounded-2xl border border-border/70 bg-bg-surface/85 p-2 shadow-[0_20px_80px_-50px_rgba(0,0,0,0.65)] md:p-3"
              >
                <button
                  type="button"
                  className="block w-full overflow-hidden rounded-xl bg-bg-base text-left"
                  onClick={() => onImageClick(src, block.alt, block.caption)}
                  aria-label={`Open page ${pageIndex + 1}`}
                >
                  <img
                    src={src}
                    alt={block.alt || `Page ${pageIndex + 1}`}
                    className="mx-auto h-auto max-h-[calc(100dvh-10rem)] w-full object-contain"
                    style={getImageAspectRatio(block)}
                    loading={index < 2 ? "eager" : "lazy"}
                  />
                </button>
                {(block.caption || block.page_index !== undefined) && (
                  <figcaption className="flex flex-wrap items-center justify-between gap-2 px-2 py-2 text-[10px] font-mono uppercase tracking-wider text-text-muted">
                    <span>Page {pageIndex + 1}</span>
                    {block.caption && <span>{block.caption}</span>}
                  </figcaption>
                )}
              </figure>
            );
          })}
        </div>
      )}
    </article>
  );
}
