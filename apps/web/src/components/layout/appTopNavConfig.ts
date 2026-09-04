import type { MessageKey } from "@lumoralingo/i18n";
import type { LucideIcon } from "lucide-react";
import { BarChart2, BookOpen, Home, ListChecks, Settings } from "lucide-react";

export type TopNavTabId = "home" | "sources" | "review" | "stats" | "settings";

export interface TopNavTab {
  id: TopNavTabId;
  messageId: MessageKey;
  icon: LucideIcon;
  path: string | null;
}

export const APP_TOP_NAV_TABS: TopNavTab[] = [
  {
    id: "home",
    messageId: "navigation:tabs.home",
    icon: Home,
    path: null,
  },
  {
    id: "sources",
    messageId: "navigation:tabs.sources",
    icon: BookOpen,
    path: "/sources",
  },
  {
    id: "review",
    messageId: "navigation:tabs.review",
    icon: ListChecks,
    path: "/review",
  },
  {
    id: "stats",
    messageId: "navigation:tabs.stats",
    icon: BarChart2,
    path: "/performance",
  },
  {
    id: "settings",
    messageId: "navigation:tabs.settings",
    icon: Settings,
    path: "/settings",
  },
];
