import type { LucideIcon } from "lucide-react";
import { BarChart2, BookOpen, Home, ListChecks, Settings } from "lucide-react";

export type TopNavTabId = "home" | "sources" | "review" | "stats" | "settings";

export interface TopNavTab {
  id: TopNavTabId;
  label: string;
  icon: LucideIcon;
  path: string | null;
}

export const APP_TOP_NAV_TABS: TopNavTab[] = [
  { id: "home", label: "Home", icon: Home, path: null },
  {
    id: "sources",
    label: "Sources",
    icon: BookOpen,
    path: "/sources?tab=library",
  },
  {
    id: "review",
    label: "Review",
    icon: ListChecks,
    path: "/review-queue",
  },
  { id: "stats", label: "Stats", icon: BarChart2, path: "/performance" },
  { id: "settings", label: "Settings", icon: Settings, path: "/settings" },
];
