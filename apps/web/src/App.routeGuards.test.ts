import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const sourceRoot = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(resolve(sourceRoot, "App.tsx"), "utf8");

function getRouteElementBlock(path: string) {
  const pathIndex = appSource.indexOf(`path="${path}"`);
  expect(pathIndex).toBeGreaterThanOrEqual(0);
  const nextRouteIndex = appSource.indexOf("<Route", pathIndex + 1);
  return appSource.slice(pathIndex, nextRouteIndex);
}

describe("App route guardrails", () => {
  it("loads the lightweight Stats boundary before its lazy chart implementation", () => {
    expect(appSource).toContain(
      'import PerformanceReport from "./views/PerformanceReport"',
    );
    expect(getRouteElementBlock("/performance")).toContain("<ProtectedRoute>");
  });

  it("exposes Books at the canonical Library route without a Sources alias", () => {
    expect(getRouteElementBlock("/library")).toContain("<ProtectedRoute>");
    expect(appSource).not.toContain('path="/sources"');
  });

  it("does not expose the retired calibration lab route", () => {
    expect(appSource).not.toContain('path="/lab/calibration"');
  });

  it("protects every development debug view route behind authentication", () => {
    for (const routePath of [
      "/debug",
      "/debug/analytics-tracker",
      "/debug/voxtral-realtime",
      "/debug/voice-lab",
      "/debug/practice",
    ]) {
      expect(getRouteElementBlock(routePath)).toContain("<ProtectedRoute>");
    }
  });

  it("protects dynamic content routes so Local-Only capability guards can run", () => {
    for (const routePath of [
      "/pdf/:itemId",
      "/mobile-pdf/:itemId",
      "/review/podcast/:itemId",
      "/podcast/feed/:feedId",
      "/podcast/playlist/:playlistId",
      "/audiobook/:bookId",
      "/comic/:itemId",
      "/player/:sourceType/:contentId",
    ]) {
      expect(getRouteElementBlock(routePath)).toContain("<ProtectedRoute>");
    }
  });

  it("does not expose Practice as a top-level product route", () => {
    expect(appSource).not.toContain('path="/practice"');
  });

  it("does not expose Voice Lab as a top-level route", () => {
    expect(appSource).not.toContain('path="/voice-lab"');
  });
});
