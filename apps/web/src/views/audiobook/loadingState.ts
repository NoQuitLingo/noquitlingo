export function shouldShowAudiobookLoader(
  isLoading: boolean,
  hasBundle: boolean,
  isCurrentBookBundle: boolean,
): boolean {
  return isLoading && (!hasBundle || !isCurrentBookBundle);
}
