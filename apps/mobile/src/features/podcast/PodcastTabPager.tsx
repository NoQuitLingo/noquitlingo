import { useCallback, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react-native";
import { Platform } from "react-native";

import { MobileTopTabPager } from "../../components/ui/MobileTopTabPager";
import type { PodcastTopTab } from "./podcastHomeHelpers";

type PodcastTab = {
  key: PodcastTopTab;
  label: string;
  Icon: LucideIcon;
};

export function PodcastTabPager({
  tabs,
  activeTab,
  navigationRequest,
  onTabChange,
  renderPage,
}: {
  tabs: PodcastTab[];
  activeTab: PodcastTopTab;
  navigationRequest?: { tab: PodcastTopTab };
  onTabChange: (tab: PodcastTopTab) => void;
  renderPage: (tab: PodcastTopTab) => ReactNode;
}) {
  const handleTabChange = useCallback(
    (tab: string) => onTabChange(tab as PodcastTopTab),
    [onTabChange],
  );
  const renderPodcastPage = useCallback(
    (tab: string) => renderPage(tab as PodcastTopTab),
    [renderPage],
  );

  return (
    <MobileTopTabPager
      activeTab={activeTab}
      mountAdjacentPages={Platform.OS !== "android"}
      navigationRequest={navigationRequest}
      onTabChange={handleTabChange}
      renderPage={renderPodcastPage}
      tabs={tabs}
      testIDPrefix="podcast"
    />
  );
}
