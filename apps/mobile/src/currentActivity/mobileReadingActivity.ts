import { readingActivity } from "@noquitlingo/shared/current-activity";

export function recordMobileReadingLookupActivity(
  input: Parameters<typeof readingActivity.lookupOpened>[0],
) {
  return readingActivity.lookupOpened(input);
}

export function recordMobileReadingAssistanceActivity(
  input: Parameters<typeof readingActivity.assistanceRequested>[0],
) {
  return readingActivity.assistanceRequested(input);
}
