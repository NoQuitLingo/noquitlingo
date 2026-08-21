import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { mapBackendRouteToMobile } from "../utils/mobileRouteMapper";
import { mobileRoutes } from "./routes";

const appDir = resolve(process.cwd(), "app");

const routeFileExists = (relativePath: string) =>
  existsSync(resolve(appDir, relativePath));

describe("mobile Expo route file contracts under Jest", () => {
  it.each([
    {
      name: "reading source detail",
      route: mapBackendRouteToMobile("/reading?source_id=source id"),
      routePattern: /^\/reading\/[^/]+$/,
      routeFile: "reading/[id].tsx",
    },
    {
      name: "podcast feed detail",
      route: mobileRoutes.podcastFeed("feed id"),
      routePattern: /^\/podcast\/[^/]+$/,
      routeFile: "podcast/[id].tsx",
    },
    {
      name: "unified podcast player",
      route: mobileRoutes.unifiedPlayer("podcast", "episode id"),
      routePattern: /^\/player\/podcast\/[^/]+$/,
      routeFile: "player/[sourceType]/[contentId].tsx",
    },
    {
      name: "unified audiobook player",
      route: mobileRoutes.unifiedPlayer("audiobook", "book id"),
      routePattern: /^\/player\/audiobook\/[^/]+$/,
      routeFile: "player/[sourceType]/[contentId].tsx",
    },
    {
      name: "comic reader",
      route: mobileRoutes.comicReader("comic id"),
      routePattern: /^\/comic\/[^/]+$/,
      routeFile: "comic/[itemId].tsx",
    },
    {
      name: "PDF reader",
      route: mobileRoutes.pdfReader("pdf id"),
      routePattern: /^\/pdf\/[^/]+$/,
      routeFile: "pdf/[itemId].tsx",
    },
    {
      name: "podcast review session",
      route: "/review/podcast/44",
      routePattern: /^\/review\/podcast\/[^/]+$/,
      routeFile: "review/podcast/[itemId].tsx",
    },
    {
      name: "design system storybook",
      route: mobileRoutes.designSystem(),
      routePattern: /^\/debug\/design-system$/,
      routeFile: "debug/design-system.tsx",
    },
    {
      name: "product voice practice",
      route: mobileRoutes.voice(),
      routePattern: /^\/voice$/,
      routeFile: "voice.tsx",
    },
    {
      name: "voice lab",
      route: mobileRoutes.voiceLab(),
      routePattern: /^\/voice-lab$/,
      routeFile: "voice-lab.tsx",
    },
  ])(
    "keeps $name backed by an app route file",
    ({ route, routePattern, routeFile }) => {
      expect(route).toMatch(routePattern);
      expect(routeFileExists(routeFile)).toBe(true);
    },
  );

  it("does not retain pre-V1 voice route wrappers", () => {
    expect(routeFileExists("debug/voice.tsx")).toBe(false);
    expect(routeFileExists("debug/voice-lab.tsx")).toBe(false);
    expect(routeFileExists("(tabs)/voice.tsx")).toBe(false);
  });
});
