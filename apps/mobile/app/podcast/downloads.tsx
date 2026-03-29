import { Redirect } from "expo-router";

export default function PodcastDownloadsRoute() {
  return <Redirect href="/podcast?tab=downloads" />;
}
