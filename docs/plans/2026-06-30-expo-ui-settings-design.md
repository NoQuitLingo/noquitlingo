# Expo UI Settings Trial Design

## Goal

Introduce `@expo/ui` in a small, reversible mobile Settings trial. The first pass should improve native-feeling controls without disturbing Reading, Podcast playback, DictionaryModal, or custom sheet behavior.

## Scope

- Install `@expo/ui` for the Expo SDK 56 mobile app.
- Add a Settings-focused adapter layer for Expo UI controls so the rest of the app does not import `@expo/ui` directly.
- Replace low-risk Settings controls:
  - Boolean rows such as Auto-Pronounce, Daily Reminder, Backend Override, and related learning toggles.
  - Enumerated Settings rows such as TTS speed, Podcast speed, Podcast shortcut mode, and Live CC provider.
- Keep the current Settings screen shell, design tokens, fallback styles, account management rows, wordbook management, dictionary source ordering, and playback cache controls.

## Non-Goals

- No full Settings rewrite with `FieldGroup` or `List` in the first pass.
- No changes to Reading renderer, Podcast player core, DictionaryModal, Reading lookup sheets, or performance-sensitive transcript lists.
- No platform-specific `@expo/ui/swift-ui` or `@expo/ui/jetpack-compose` imports.

## Architecture

Create a small adapter under `apps/mobile/src/features/settings/` that wraps universal `@expo/ui` controls. `Switch` uses `Host`; the SDK 56 drop-in `Picker` uses the documented `@expo/ui/community/picker` import and receives width constraints through its `style` prop. Settings owns the row layout and design-token styling; the adapter owns native control wiring and keeps import churn localized.

## Testing

Run these checks after implementation:

- `pnpm --filter @lumoralingo/mobile run test`
- `pnpm --filter @lumoralingo/mobile run typecheck`
- `pnpm --filter @lumoralingo/mobile run lint:styles`

If a mobile runtime is available, perform a Settings screen smoke test after automated checks.
