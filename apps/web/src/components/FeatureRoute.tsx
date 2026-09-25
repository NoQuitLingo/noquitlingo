import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import type { FeatureId } from "@lumoralingo/shared/feature-release";
import { useFeatureEnabled } from "../hooks/useFeatureEnabled";

export function FeatureRoute({
  feature,
  children,
}: {
  feature: FeatureId;
  children: ReactNode;
}) {
  return useFeatureEnabled(feature) ? (
    children
  ) : (
    <Navigate to="/library" replace />
  );
}
