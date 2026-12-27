# Mobile Agent Guide

Applies to `apps/mobile/`. Follow the [root instructions](../../AGENTS.md) and use
this file to locate Mobile owners and task-specific playbooks. Read
[Mobile Architecture](../../docs/playbooks/mobile-architecture.md) before changing
startup, navigation, Reading or playback contracts.

Dependency versions and runnable scripts belong to `package.json`,
`pnpm-workspace.yaml` and the current configuration files. Keep detailed runtime
procedures in the linked playbooks; update this guide when ownership changes.

## Directory Map

```text
apps/mobile/
|-- app/                         Expo Router routes, layouts and page orchestration
|   |-- (tabs)/                  Home, Library, Podcast, Review, Stats and Settings
|   |-- reading/                Native prose/page Reading entry and orchestration
|   |-- player/                 Transcript-backed Intensive Listening
|   |-- podcast/                Podcast details, normal player and playlist routes
|   |-- audiobook/              Audiobook entry and normal listening routes
|   `-- auth/, settings/, ...   Other domain routes and route guards
|-- src/
|   |-- features/               Domain screens, hooks, renderers and local helpers
|   |-- services/               Playback, download, progress and voice services
|   |-- lib/                    Platform, account, storage, file and query adapters
|   |-- components/             Reusable native UI; ui/ owns shared control primitives
|   |-- navigation/             Route builders, auth guards and tab/screen chrome
|   |-- hooks/                  Mobile-specific reusable hooks
|   |-- contextualLookup/       Mobile explanation streaming and observable state
|   |-- currentActivity/        Domain-to-Current-Activity projections and bridges
|   |-- i18n/                   Locale bootstrap and native direction recovery
|   |-- theme/, styles/         Theme scopes and thin generated-token consumers
|   |-- utils/                  App-specific utilities and platform helpers
|   |-- storybook/              Stories and design review surfaces
|   `-- test/                   Shared test setup, providers and native shims
|-- modules/                    Maintained Expo native module sources
|   |-- local-dictionaries/     Android/Apple linked dictionary and presentation bridge
|   |-- noquitlingo-media3-audio/    Android playback service, queues and decoded PCM tap
|   |-- mini-player-edge/       Android edge gestures and iOS tab/dock geometry
|   `-- reading-end-anchor/     iOS scroll anchors and reflow views
|-- plugins/                    Native configuration and build adaptations
|-- scripts/                    Style/route audits, captures and diagnostics
|-- maestro/                    Native journey definitions and runner documentation
|-- .rnstorybook/               Storybook runtime configuration
`-- locales/, assets/          Native locale metadata and bundled assets
```

Feature names reflect existing ownership: `sources` contains Books Library,
`visual-reading` contains Comics, `pdf-webview` hosts PDF, and `nav` owns Home.
Reading, player, podcast, audiobook, review, settings and voice have separate
feature directories. Diagnostic and performance surfaces remain under their
own feature directories.

## Key Entry Points And Responsibilities

Paths below are relative to `apps/mobile/`.

| Entry                                                             | Responsibility                                                                                                                                             |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.js`                                                        | Loads encoding/startup instrumentation before Expo Router.                                                                                                 |
| `app/_layout.tsx`                                                 | Assembles locale/theme/query providers, auth guards, startup handoff, navigation and global service/activity hosts.                                        |
| `app/(tabs)/_layout.tsx`, `app/(tabs)/library.tsx`                | Own native navigation and the retained Books/Audiobooks/Comics pager.                                                                                      |
| `app/reading/[id].tsx`, `src/features/reading/native/`            | Own Reading entry, restore/progress/highlight orchestration and native paragraph/page rendering.                                                           |
| `app/player/[sourceType]/[contentId].tsx`, `src/features/player/` | Own transcript-backed Intensive Listening, replay and learning controls.                                                                                   |
| `src/lib/platform-init.ts`                                        | Installs platform/storage adapters and owns account/backend transitions and preference synchronization.                                                    |
| `src/lib/queryLifecycle.ts`                                       | Owns React Query foreground/connectivity integration.                                                                                                      |
| `src/lib/mobileClientCache.ts`, `mobileCacheDatabase.ts`          | Adapt shared rebuildable caches to native storage under the private `client-content/` document directory. Both files are in `src/lib/`.                    |
| `src/lib/mobileLocalData.ts`, `activeWordbookSnapshot.ts`         | Open durable client-data storage and bridge committed highlights into memory. Both files are in `src/lib/`.                                                |
| `src/services/AudioService.ts`, `AudiobookPlaybackService.ts`     | Own app-lived normal Podcast and Audiobook playback respectively; both files are in `src/services/`.                                                       |
| `src/services/MobileAudioOwnership.ts`                            | Arbitrates normal Podcast, normal Audiobook and Intensive playback with generation-scoped leases.                                                          |
| `src/services/DownloadService.ts`, `AudiobookDownloadService.ts`  | Own their domains' downloads and task lifetimes; both files are in `src/services/`. Audiobook progress and learning retain separate service/outbox owners. |
| `src/navigation/routes.ts`, `authGuard.ts`                        | Build canonical routes and calculate auth redirects; both files are in `src/navigation/`.                                                                  |
| `src/theme/`, `src/styles/`, `src/i18n/mobileI18n.ts`             | Select generated theme values and synchronize UI locale/native direction.                                                                                  |

Some `app/` files are route wrappers; Reading and Intensive Listening still own
substantial page orchestration there. Account for those owners when changing a
flow rather than assuming every route is a thin export.

## Long-Term Boundaries

- **Shared logic:** `packages/api` owns transport, authentication, endpoint contracts
  and generated API types. `packages/shared` owns cross-client business logic,
  read models, cache policy and local-data capabilities; `packages/store` supplies
  shared Zustand state and injectable storage. Platform rendering/navigation and
  native adapters stay in Mobile. Use package public exports; shared code does
  not import Mobile UI.
- **Durable data:** `client-data/client-data.sqlite` contains business records,
  pending operations and checkpoints. Cache clearing/repair cannot delete it.
  Highlights have one durable client-data owner. Preserve existing preference,
  bookmark, download and delegated outbox owners instead of duplicating journals.
- **Identity:** Bind work to the account, normalized backend and initiating runtime
  generation. A→B→A is a new runtime. Authentication owns retained-local admission;
  credential expiry and explicit logout have different effects. Follow the API
  and local-data contracts rather than inferring authority from a cached user.
- **Playback/rendering:** Normal audio owners outlive their routes and coordinate
  through `MobileAudioOwnership`. Ordinary prose Reading uses the native renderer;
  PDF's isolated WebView has a separate contract. Current Activity projects domain
  state and confirmed facts; it does not replace domain persistence.
- **Theme/locale:** Edit canonical token and catalog sources in `packages/ui-tokens`
  and `packages/i18n`. Product UI consumes the Mobile theme scope and shared i18n
  runtime. Regenerate derived artifacts; keep critical native paint in themed RN
  styles. Locale/RTL changes must preserve the native restart contract.
- **Native sources:** `modules/`, `plugins/` and app configuration are maintained
  inputs. Top-level `android/` and `ios/` are ignored generated projects. Native
  dependency/module/plugin, permission, service or native locale changes need the
  matching native build; Metro/OTA cannot deliver those changes. Follow the
  affected module's build procedure before regenerating/installing a client.

## Task → Playbook

Load the documents for the affected boundary rather than the entire index.

| Task                                                            | Read                                                                                                                                                                                                                   |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Startup, navigation, Library, Reading or player behavior        | [Mobile Architecture](../../docs/playbooks/mobile-architecture.md)                                                                                                                                                     |
| Duo, rotation, safe areas, reflow or tab/list patch upgrades    | [Mobile Adaptive Layout](../../docs/playbooks/mobile-adaptive-layout.md)                                                                                                                                               |
| Shared hooks, Zustand selectors or Current Activity             | [Shared Hooks / View Model](../../docs/playbooks/shared-hooks-view-model.md)                                                                                                                                           |
| API, authentication or account/backend transitions              | [API Client](../../docs/playbooks/api-client.md)                                                                                                                                                                       |
| Durable local records, commands, preparation or synchronization | [Local data](../../docs/playbooks/local-data.md)                                                                                                                                                                       |
| Rebuildable JSON, cover/page caches or cache controls           | [Client Read Cache](../../docs/playbooks/client-read-cache.md)                                                                                                                                                         |
| Native styles or theme tokens                                   | [Design Tokens](../../docs/playbooks/design-tokens-best-practices.md), [Mobile Pitfalls](../../docs/playbooks/mobile-dev-pitfalls.md)                                                                                  |
| UI copy, catalogs, locale metadata or RTL                       | [Internationalization](../../docs/playbooks/internationalization.md)                                                                                                                                                   |
| Reading highlights or contextual lookup                         | [Content Renderer](../../docs/playbooks/content-renderer.md), [Contextual Lookup](../../docs/playbooks/contextual-lookup.md)                                                                                           |
| Normal audio, background playback or Media3                     | [Podcast Runtime](../../docs/playbooks/podcast-system-runtime.md), [Audiobook System](../../docs/playbooks/audiobook-system.md), [Media3 Automation](../../docs/playbooks/mobile-podcast-android-media3-automation.md) |
| Linked/device dictionaries                                      | [Native module README](modules/local-dictionaries/README.md), [Dictionary Runtime](../../docs/playbooks/dictionary-runtime.md)                                                                                         |
| PDF or Comics                                                   | [PDF Runtime](../../docs/playbooks/pdf-runtime.md), [Comic Protocol](../../docs/playbooks/comic-content-protocol.md)                                                                                                   |
| Voice/audio capture                                             | [Voice Integrations](../../docs/playbooks/voice-integrations.md), [Mobile Voice Debugging](../../docs/playbooks/mobile-voice-debugging.md)                                                                             |
| Device debugging or performance                                 | [CDP/ADB](../../docs/playbooks/mobile-cdp-adb-debugging.md), [React Profiler](../../docs/playbooks/mobile-react-profiler.md)                                                                                           |
| Storybook or visual acceptance                                  | [Storybook](../../docs/playbooks/storybook.md), [Visual Verification](../../docs/playbooks/visual-automation-verification.md)                                                                                          |
| Tests or native journeys                                        | [Frontend/Mobile Testing](../../docs/playbooks/frontend-mobile-testing.md), [Maestro README](maestro/README.md)                                                                                                        |

## Verification

Choose checks for the affected behavior using
[Post-Change Verification](../../docs/playbooks/post-change-verification.md).
Tests are colocated with source; shared setup belongs in `src/test/`. Check
existing coverage first and pass focused file filters to the appropriate runner.

From the repository root:

```bash
pnpm --filter @noquitlingo/mobile dev
pnpm --filter @noquitlingo/mobile test
pnpm --filter @noquitlingo/mobile test:jest
pnpm --filter @noquitlingo/mobile typecheck
pnpm --filter @noquitlingo/mobile lint
```

- `test` is Vitest for pure logic, scripts and retained adapter contracts;
  `test:jest` is the formal Jest/RNTL UI/route lane. Follow the testing playbook
  for environment ownership and mocks.
- `lint` runs style and route audits. `test:mobile` combines Vitest and lint only;
  Jest and typecheck remain separate. Use root `pnpm test:ci` when the affected
  shared/client boundaries require the broader gate.
- Native unit tests and device journeys are separate from JS checks. Use the
  Media3/module gate for native changes and Maestro for owned native journeys;
  keep learning mutations inside the testing playbook's isolated controller.
  Ordinary Maestro scripts require an installed app and an already-running Metro.
- Pure documentation changes need `git diff --check` and validation of edited
  paths, links and commands; no application runtime is required.
