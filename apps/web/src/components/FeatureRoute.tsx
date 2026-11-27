import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { useClientPolicyReady } from "@lumoralingo/shared/client-policy";
import {
  featureReleaseStatus,
  type FeatureId,
} from "@lumoralingo/shared/feature-release";
import { useFeatureEnabled } from "../hooks/useFeatureEnabled";

export function FeatureRoute({
  feature,
  children,
}: {
  feature: FeatureId;
  children: ReactNode;
}) {
  const enabled = useFeatureEnabled(feature);
  const policyReady = useClientPolicyReady();
  if (featureReleaseStatus[feature] === "beta" && !policyReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-surface-canvas">
        <div className="w-12 h-12 border-4 border-action-primary-bg/30 border-t-action-primary-bg rounded-full animate-spin" />
      </div>
    );
  }
  return enabled ? children : <Navigate to="/library" replace />;
}
