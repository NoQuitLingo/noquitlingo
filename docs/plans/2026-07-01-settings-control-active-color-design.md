# Settings Control Active Color Design

Goal: make Settings native controls use the app's black active color instead of platform blue.

Scope is limited to `apps/mobile/src/features/settings/ExpoSettingsControls.tsx`. The Settings adapter will keep native controls but pass explicit active colors: iOS uses the SwiftUI `tint` modifier on universal `@expo/ui` controls, while Android uses the Jetpack Compose `Switch` and `Checkbox` exports because they expose `colors` props. Picker and Dictionary custom checkbox styling stay unchanged.

Verification: update Settings behavior mocks to capture tint/color props, then run the Settings behavior test, mobile typecheck, and mobile style audit.
