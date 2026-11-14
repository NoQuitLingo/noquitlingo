import { Redirect, useLocalSearchParams } from "expo-router";
import { parseReviewBrowseLocation } from "@lumoralingo/shared";
import { mobileRoutes } from "../../src/navigation/routes";

export default function ReviewBrowseRedirect() {
  const params = useLocalSearchParams();
  const value = parseReviewBrowseLocation(params);
  return <Redirect href={mobileRoutes.tabReview({ ...value }) as never} />;
}
