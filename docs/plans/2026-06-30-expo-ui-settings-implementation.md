# Expo UI Settings Trial Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a small `@expo/ui` Settings trial that replaces low-risk toggles and enum rows with native universal controls.

**Architecture:** Keep the current Settings screen structure and tokens. Add a Settings-local adapter that wraps `@expo/ui` universal `Host`/`Switch` and the SDK 56 drop-in `Picker` from `@expo/ui/community/picker`, then consume it only from `apps/mobile/app/settings.tsx`.

**Tech Stack:** Expo SDK 56, React Native 0.85, `@expo/ui` universal components, NativeWind, Vitest/Jest mobile tests.

---

### Task 1: Add Dependency

**Files:**
- Modify: `apps/mobile/package.json`
- Modify: `pnpm-lock.yaml`

**Steps:**
1. Run `pnpm --filter @lumoralingo/mobile add @expo/ui` or the equivalent Expo-compatible install command.
2. Confirm `apps/mobile/package.json` includes `@expo/ui` in dependencies.

### Task 2: Add Settings Expo UI Adapter

**Files:**
- Create: `apps/mobile/src/features/settings/ExpoSettingsControls.tsx`

**Steps:**
1. Create `ExpoSettingsSwitch` using `Host matchContents` and universal `Switch`.
2. Create `ExpoSettingsPicker` using the documented `@expo/ui/community/picker` import with typed string/number option values and width constraints passed through the Picker `style` prop.
3. Keep the adapter narrow. It should not own Settings row layout, labels, icons, or tokens.

### Task 3: Replace Settings Toggles and Enum Rows

**Files:**
- Modify: `apps/mobile/app/settings.tsx`
- Test: `apps/mobile/src/features/settings/settings-screen.behavior.test.tsx`

**Steps:**
1. Remove React Native `Switch` import from Settings.
2. Update the internal `Item` helper to render `ExpoSettingsSwitch` for boolean rows.
3. Add `pickerOptions` / `onPickerChange` support to `Item` for enum rows.
4. Replace click-to-cycle rows for TTS speed, Podcast speed, Podcast shortcut mode, and Live CC provider with `ExpoSettingsPicker`.
5. Preserve current labels, values, and store writes.

### Task 4: Verification

**Commands:**
- `pnpm --filter @lumoralingo/mobile run test`
- `pnpm --filter @lumoralingo/mobile run typecheck`
- `pnpm --filter @lumoralingo/mobile run lint:styles`

**Expected:**
- All commands pass, or any failures are documented with exact output and whether they are caused by this change.

### Task 5: UI Smoke Test

**Steps:**
1. If a mobile runtime is available, launch the mobile app.
2. Navigate to Settings.
3. Verify toggles can change and enum rows open/select without crashing.
4. Stop simulator servers after the UI session.
