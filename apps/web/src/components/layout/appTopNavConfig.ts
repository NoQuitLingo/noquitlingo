import type { LucideIcon } from "lucide-react";
import {
  BarChart2,
  BookOpen,
  Compass,
  Home,
  ListChecks,
  Settings,
} from "lucide-react";

export type TopNavTabId =
  | "home"
  | "library"
  | "discover"
  | "review"
  | "stats"
  | "settings";

export interface TopNavTab {
  id: TopNavTabId;
  label: string;
  icon: LucideIcon;
  path: string | null;
}

export const APP_TOP_NAV_TABS: TopNavTab[] = [
  { id: "home", label: "Home", icon: Home, path: null },
  {
    id: "library",
    label: "Library",
    icon: BookOpen,
    path: "/sources?tab=library",
  },
  {
    id: "discover",
    label: "Discover",
    icon: Compass,
    path: "/sources?tab=discover",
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
