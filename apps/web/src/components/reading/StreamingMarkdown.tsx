import { useMemo, type ComponentProps } from "react";
import ReactMarkdown from "react-markdown";
import {
  STREAMING_FADE_DURATION_MS,
  STREAMING_FADE_INITIAL_OPACITY,
  splitStreamingRevealPieces,
  usePacedStreamingTextReveal,
  type StreamingRevealRange,
} from "@lumoralingo/shared";

interface HastPosition {
  start?: { offset?: number };
}

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  position?: HastPosition;
}

interface StreamingMarkdownProps {
  children: string;
  isStreaming: boolean;
  revealKey: string;
  components?: ComponentProps<typeof ReactMarkdown>["components"];
}

type PacedStreamingMarkdownProps = Omit<StreamingMarkdownProps, "revealKey">;

const streamingRevealStyle = {
  "--streaming-fade-duration": `${STREAMING_FADE_DURATION_MS}ms`,
  "--streaming-fade-initial-opacity": STREAMING_FADE_INITIAL_OPACITY,
};

function createStreamingRevealPlugin(revealPlan: StreamingRevealRange[]) {
  return () => (tree: HastNode) => {
    const transformChildren = (node: HastNode) => {
      if (
        node.type === "element" &&
        (node.tagName === "code" || node.tagName === "pre")
      ) {
        return;
      }
      if (!node.children) return;

      node.children = node.children.flatMap((child) => {
        if (child.type !== "text" || typeof child.value !== "string") {
          transformChildren(child);
          return [child];
        }

        const sourceStart = child.position?.start?.offset;
        if (sourceStart === undefined) return [child];

        const pieces = splitStreamingRevealPieces(
          child.value,
          sourceStart,
          revealPlan,
        );
        if (pieces.every((piece) => piece.revealStep === null)) return [child];

        return pieces.map<HastNode>((piece) =>
          piece.revealStep === null
            ? { type: "text", value: piece.text }
            : {
                type: "element",
                tagName: "span",
                properties: {
                  className: ["streaming-word-reveal"],
                  style: streamingRevealStyle,
                },
                children: [{ type: "text", value: piece.text }],
              },
        );
      });
    };

    transformChildren(tree);
  };
}

function PacedStreamingMarkdown({
  children,
  isStreaming,
  components,
}: PacedStreamingMarkdownProps) {
  const { visibleText, revealPlan } = usePacedStreamingTextReveal({
    text: children,
    isStreaming,
  });
  const rehypePlugins = useMemo(
    () => [createStreamingRevealPlugin(revealPlan)],
    [revealPlan],
  );

  return (
    <ReactMarkdown components={components} rehypePlugins={rehypePlugins}>
      {visibleText}
    </ReactMarkdown>
  );
}

/** Web renderer for the shared paced lookup-stream presentation. */
export function StreamingMarkdown({
  revealKey,
  ...props
}: StreamingMarkdownProps) {
  return <PacedStreamingMarkdown key={revealKey} {...props} />;
}
