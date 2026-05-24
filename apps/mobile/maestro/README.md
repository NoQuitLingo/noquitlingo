# Mobile Maestro Smoke

This directory contains the first-phase mobile runtime smoke flow for Maestro.

## Prerequisites

- Install Maestro outside pnpm: https://maestro.mobile.dev/getting-started/installing-maestro
- Start an iOS simulator or Android emulator, or connect a physical device.
- Install and launch a development/native build for `com.lumoralingo.practice`.
- Use `pnpm --filter @lumoralingo/mobile android` or `pnpm --filter @lumoralingo/mobile ios` to create a native build when needed.
- Start Metro for the dev client before running Maestro: `pnpm --filter @lumoralingo/mobile start`.
- On Android, ensure Metro is reachable from the device with `adb reverse tcp:8081 tcp:8081`. The package scripts run this automatically and are therefore Android-oriented.
- Verify the focused app id is `com.lumoralingo.practice`; the smoke flows do not target Expo Go.

## Run

```powershell
pnpm --filter @lumoralingo/mobile test:e2e
pnpm --filter @lumoralingo/mobile test:e2e:smoke
pnpm --filter @lumoralingo/mobile test:e2e:reading
```

`test:e2e` runs every flow under `maestro/`. The focused aliases are for local diagnosis and still require the same running Metro server, installed dev client/native app, and connected simulator or device. On iOS-only machines, run Maestro directly after starting Metro, for example `maestro test maestro/smoke.yaml`, because the package scripts invoke Android `adb reverse` first.

## Gate Policy

The Phase 1 Maestro smoke is manual/nightly only. It is not a required PR gate until CI has a prepared simulator/device and stable native build provisioning.

The flow targets the development/native app id from `apps/mobile/app.json`. If only Expo Go is available, use a separate non-required local flow with the Expo Go app id and a `lumoralingo://` deep link; do not replace this native-build smoke with an Expo Go-only flow.
