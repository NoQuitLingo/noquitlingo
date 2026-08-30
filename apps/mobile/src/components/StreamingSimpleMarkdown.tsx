import type { StyleProp, TextStyle } from "react-native";
import { useStreamingTextReveal } from "@lumoralingo/shared";

import { SimpleMarkdown } from "./SimpleMarkdown";

interface StreamingSimpleMarkdownProps {
  children: string;
  isStreaming: boolean;
  revealKey: string;
  style?: StyleProp<TextStyle>;
  compact?: boolean;
}

/** Native Markdown renderer that fades in only newly committed stream words. */
export function StreamingSimpleMarkdown({
  children,
  isStreaming,
  revealKey,
  style,
  compact,
}: StreamingSimpleMarkdownProps) {
  const { visibleText, revealPlan } = useStreamingTextReveal({
    text: children,
    isStreaming,
    resetKey: revealKey,
  });

  return (
    <SimpleMarkdown compact={compact} revealPlan={revealPlan} style={style}>
      {visibleText}
    </SimpleMarkdown>
  );
}
