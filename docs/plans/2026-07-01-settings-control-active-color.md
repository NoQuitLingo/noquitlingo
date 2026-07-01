# Settings Control Active Color Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace blue active Settings controls with the app's black token color.

**Architecture:** Keep all changes in the Settings control adapter. Use platform-native Expo UI controls with explicit active color props/modifiers.

**Tech Stack:** Expo React Native, `@expo/ui`, SwiftUI modifiers, Jetpack Compose colors, Vitest.

---

### Task 1: Add Active Color Props

**Files:**
- Modify: `apps/mobile/src/features/settings/ExpoSettingsControls.tsx`
- Modify: `apps/mobile/src/features/settings/settings-screen.behavior.test.tsx`

**Steps:**
1. Import SwiftUI `tint` and Jetpack Compose `Switch`/`Checkbox`.
2. Define Settings active colors from `colorTokens.text.primary` and supporting neutral track/checkmark colors.
3. Render Android Switch/Checkbox with Jetpack Compose `colors` props.
4. Render iOS/default Switch/Checkbox with universal `@expo/ui` controls and `modifiers={[tint(activeColor)]}`.
5. Update mocks to assert the color configuration is passed.
6. Run focused Settings tests and typecheck.
