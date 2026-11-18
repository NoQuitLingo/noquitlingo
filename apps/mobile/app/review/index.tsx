import { Redirect, useLocalSearchParams } from "expo-router";
import { parseReviewBrowseLocation } from "@lumoralingo/shared";
import { mobileRoutes } from "../../src/navigation/routes";

export default function ReviewBrowseRedirect() {
  const params = useLocalSearchParams();
  const value = parseReviewBrowseLocation(params);
  const restore = params.restore === "1" ? "1" : undefined;
  return (
    <Redirect href={mobileRoutes.tabReview({ ...value, restore }) as never} />
  );
}
