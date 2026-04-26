import type { ReactNode } from "react";
import { SafeAreaView } from "react-native-safe-area-context";
import type { Edge } from "react-native-safe-area-context";

type SafeScreenProps = {
  children: ReactNode;
  className?: string;
  edges?: Edge[];
};

export function SafeScreen({
  children,
  className,
  edges = ["top", "left", "right"],
}: SafeScreenProps) {
  return (
    <SafeAreaView edges={edges} className={`flex-1 bg-bg-base ${className || ""}`.trim()}>
      {children}
    </SafeAreaView>
  );
}
