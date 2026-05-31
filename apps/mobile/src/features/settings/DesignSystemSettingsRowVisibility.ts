export function shouldShowDesignSystemSettingsRow() {
  return __DEV__ && process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true";
}
