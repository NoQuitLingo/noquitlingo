import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useClientPolicyReady } from "@noquitlingo/shared/client-policy";
import {
  featureReleaseStatus,
  type FeatureId,
} from "@noquitlingo/shared/feature-release";
import { useFeatureEnabled } from "../hooks/useFeatureEnabled";

export function FeatureRoute({
  feature,
  children,
  fallback,
}: {
  feature: FeatureId;
  children: ReactNode;
  fallback?: ReactNode;
}) {
  const { pathname } = useLocation();
  const enabled = useFeatureEnabled(feature, pathname);
  const policyReady = useClientPolicyReady();
  if (featureReleaseStatus[feature] === "beta" && !policyReady) return null;
  return enabled ? children : (fallback ?? <Navigate to="/library" replace />);
}
