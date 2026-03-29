import { Redirect } from "expo-router";

export default function PodcastFavoritesRoute() {
  return <Redirect href="/podcast?tab=favorites" />;
}
