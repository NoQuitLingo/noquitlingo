import type { MessageKey } from "@noquitlingo/i18n";
import type { NavigationIconId } from "@noquitlingo/shared/navigation-icon-motion";

export type TopNavTabId = NavigationIconId;

export interface TopNavTab {
  id: TopNavTabId;
  messageId: MessageKey;
  path: string | null;
}

export const APP_TOP_NAV_TABS: TopNavTab[] = [
  {
    id: "home",
    messageId: "navigation:tabs.home",
    path: null,
  },
  {
    id: "library",
    messageId: "navigation:tabs.library",
    path: "/library",
  },
  {
    id: "podcast",
    messageId: "navigation:tabs.podcast",
    path: "/podcast",
  },
  {
    id: "review",
    messageId: "navigation:tabs.review",
    path: "/review",
  },
  {
    id: "stats",
    messageId: "navigation:tabs.stats",
    path: "/performance",
  },
  {
    id: "settings",
    messageId: "navigation:tabs.settings",
    path: "/settings",
  },
];
