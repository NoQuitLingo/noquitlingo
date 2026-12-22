import type { StyleProp, TextStyle } from "react-native";
import { usePacedStreamingTextReveal } from "@noquitlingo/shared";

import { SimpleMarkdown } from "./SimpleMarkdown";

interface StreamingSimpleMarkdownProps {
  children: string;
  isStreaming: boolean;
  paceOnMount?: boolean;
  revealKey: string;
  style?: StyleProp<TextStyle>;
  compact?: boolean;
}

type PacedStreamingMarkdownProps = Omit<
  StreamingSimpleMarkdownProps,
  "revealKey"
>;

function PacedStreamingMarkdown({
  children,
  isStreaming,
  paceOnMount,
  style,
  compact,
}: PacedStreamingMarkdownProps) {
  const { visibleText, revealPlan } = usePacedStreamingTextReveal({
    text: children,
    isStreaming,
    paceOnMount,
  });

  return (
    <SimpleMarkdown
      compact={compact}
      streamingTailPlan={revealPlan}
      style={style}
    >
      {visibleText}
    </SimpleMarkdown>
  );
}

/** Native renderer for the shared paced lookup-stream presentation. */
export function StreamingSimpleMarkdown({
  revealKey,
  ...props
}: StreamingSimpleMarkdownProps) {
  return <PacedStreamingMarkdown key={revealKey} {...props} />;
}
