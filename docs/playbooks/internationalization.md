# Internationalization

This playbook is the maintained contract for LumoraLingo UI localization, explanation-language behavior, catalog authoring, RTL support, and release verification. The historical design rationale lives in [`docs/plans/2026-09-02-i18n-architecture-and-clean-cut-migration.md`](../plans/2026-09-02-i18n-architecture-and-clean-cut-migration.md).

## Production Locale Matrix

| Product locale | Language               | Direction |
| -------------- | ---------------------- | --------- |
| `en-US`        | American English       | LTR       |
| `zh-CN`        | Simplified Chinese     | LTR       |
| `zh-TW`        | Traditional Chinese    | LTR       |
| `ja-JP`        | Japanese               | LTR       |
| `ko-KR`        | Korean                 | LTR       |
| `es-419`       | Latin American Spanish | LTR       |
| `pt-BR`        | Brazilian Portuguese   | LTR       |
| `fr-FR`        | French                 | LTR       |
| `de-DE`        | German                 | LTR       |
| `ru-RU`        | Russian                | LTR       |
| `ar-SA`        | Modern Standard Arabic | RTL       |
| `hi-IN`        | Hindi                  | LTR       |
| `id-ID`        | Indonesian             | LTR       |
| `vi-VN`        | Vietnamese             | LTR       |
| `th-TH`        | Thai                   | LTR       |

`en-US` is the source catalog and disaster fallback. Every other production locale must be complete; normal product behavior must not rely on English missing-key fallback.

## Keep Language Concepts Independent

Never reuse one language field for another purpose:

- `uiLocalePreference`: `system` or one product locale; controls buttons, menus, errors, accessibility copy, and formatting.
- `resolvedUiLocale`: the supported locale selected for one runtime.
- `learningLanguage`: the language being learned; currently `en`.
- `explanationLocale`: the independently persisted support language for generated explanations.
- `feedbackMode`: `target`, `explanation`, or `bilingual`.
- `contentLanguage`: source metadata for books, podcasts, captions, and other material.
- `speechLocale`: the ASR/TTS pronunciation locale.
- `targetLanguage` in the extension: translation or AI-output language, not its UI locale.

Changing the UI locale must not silently change learning content, speech models, dictionary data, or explanation language. A new user's explanation locale may be initialized from the system language once, but is persisted and changed independently afterward. iOS dictionary dictation has a separate device-local `iosDictationLocale` preference: its **Follow explanation language** default follows the persisted explanation locale independently of UI changes, while a selected language stays fixed. Legacy automatic `app` values normalize to `explanation` without changing explicit locale overrides. This does not alter Voice Practice, Live CC, or pronunciation language.

## Reading and Generated-Explanation Contract

UI chrome is translated through `uiLocalePreference`. Source content and licensed dictionary bodies remain content data and are not automatically translated.

Generated learning stages use explicit language contracts:

- Reading Sentence Inspector: stages 1-2 use `learningLanguage`; stage 3 uses `explanationLocale`.
- Reading contextual word or phrase lookup: initial `default` and `simple` use `learningLanguage`; initial `deep` uses `explanationLocale`. Follow-up answers use the current question's language (or an explicitly requested language), with `explanationLocale` only as a fallback when the question's language is unclear.
- Sentence Study and Reading Review whole-sentence lookup: regular and Simplify use `learningLanguage`; Deep dive uses `explanationLocale`.
- Legacy standalone Sentence Review stages 1–3 use `learningLanguage`; stage 4 uses `explanationLocale`.
- Voice Practice support-language fallback uses `explanationLocale`.

Backend prompts must obtain a prompt-safe language name from `app/models/core/language_schemas.py` instead of embedding Chinese- or English-specific branches. Prompt and cache inputs that vary by generated language must include `learningLanguage`, `explanationLocale`, and `feedbackMode` as applicable.

The legacy Practice migration must preserve meaning, not only rename enums: `zh` and `mixed` initialize an unset account `explanationLocale` to `zh-CN`, without replacing an explicit choice or changing the UI locale. Migrate frozen session settings and their language policy too, using each session's saved language rather than today's account preference. Preference backfills must advance the sync revision and field timestamp. Downgrade restores legacy setting names but retains the independent locale and frozen policy so newer user choices are not erased. Verify this on a recent production-backup copy before release; fresh-database round trips alone cannot detect a resumed session silently switching languages.

Do not call an external translation API, add runtime machine translation, or ask an LLM to translate product catalogs on demand. Product locale files are authored, reviewed source artifacts and are bundled for offline operation.

## Main Catalog Ownership

The source of truth is:

```text
packages/i18n/src/locales/<BCP-47 locale>/<namespace>.json
```

The 17 namespaces are `activity`, `aui`, `auth`, `common`, `content`, `desktop`, `diagnostics`, `dictionary`, `errors`, `learning`, `navigation`, `player`, `podcast`, `reading`, `settings`, `sources`, and `voice`.

Rules:

- Use semantic keys, never English sentences as keys.
- Translate a complete thought; do not concatenate translated fragments.
- Preserve named placeholders exactly.
- Supply every plural category required by `Intl.PluralRules` for that locale.
- Do not put HTML in catalogs.
- Do not translate user content, identifiers, paths, URLs, provider names, model IDs, analytics values, or protocol enums.
- If a reviewed translation intentionally equals the English source, record the exact key and value in `packages/i18n/scripts/source-equality-allowlist.json`.
- Never hand-edit `packages/i18n/src/catalogs.ts`, `catalogLoaders.ts`, or files under `src/generated/`; regenerate them.
- Runtime startup loads only the selected locale and English fallback through the generated literal-import catalog loaders. Await a target catalog before changing locale. Every authored locale remains a bundled asset (and Web service-worker precache entry); no translation API or remote catalog service is involved. The eager all-locale registry is reserved for test/pseudolocale tooling, not production bootstrap.

After changing locale files:

```bash
pnpm --filter @lumoralingo/i18n generate
pnpm --filter @lumoralingo/i18n lint
pnpm --filter @lumoralingo/i18n typecheck
pnpm --filter @lumoralingo/i18n test
```

The catalog lint checks namespace and semantic-key parity, placeholders, locale-specific plural categories, empty values, HTML, reviewed source-equal values, generated output, and product-copy guardrails.

## React Locale Changes and Effects

- Do not infer translation callback identity solely from `useCallback([i18n])`
  in our adapter. Installed `react-i18next` 17 returns a language-scoped i18n
  wrapper; `t`, `formatMessage`, and `formatter` can all change on a locale switch.
  Use the real provider in locale-switch tests, not a permanently stable mock.
- Include translation/formatting dependencies in callbacks that read them.
  For memoized labels, prefer a translated string as an explicit input rather
  than relying on incidental callback or locale invalidation.
- Keep automatic media playback and data-load triggers separate from localized
  feedback. A changed UI translator must not restart playback, replay mutations,
  or turn draft filters into automatic requests. In Web React 19.2, an Effect
  Event can read current feedback callbacks while the owning effect retains its
  explicit item/preference triggers; it is not a way to hide reactive inputs.
- Verify both sides: locale changes update visible/activity copy, while request
  and playback counts stay unchanged unless the user changes their actual inputs.

## Locale Negotiation

Canonical product values use BCP 47 hyphenated tags. External underscores are normalized before matching; Chrome `_locales` directory names are adapter-specific exceptions.

Important mappings:

- `zh-Hans`, `zh-CN`, and `zh-SG` -> `zh-CN`.
- `zh-Hant`, `zh-TW`, `zh-HK`, and `zh-MO` -> `zh-TW`.
- Other regional variants map by supported language to the product locale.
- Unsupported or malformed values fall back to `en-US`.

`system` resolves against ordered platform preferences on each device. Persist the preference, not a translated label. Re-resolve after account activation or when platform languages change in system mode.

## Platform Boundaries

### Web

`apps/web/src/i18n/webI18n.ts` owns browser negotiation, bootstrap persistence, runtime synchronization, and `<html lang/dir>` metadata. Vite emits one localized PWA manifest per production locale. Catalogs remain bundled for offline startup, so `pnpm --filter @lumoralingo/web build` is also the service-worker precache size gate.

Use logical Tailwind utilities such as `start-*`, `end-*`, `ms-*`, `me-*`, `ps-*`, `pe-*`, `border-s-*`, and `border-e-*` for semantic layout. Use `apps/web/src/components/ui/DirectionalIcons.tsx` for semantic back, forward, and disclosure controls.

### Mobile

`apps/mobile/src/i18n/mobileI18n.ts` owns Expo locale detection and runtime synchronization. Pin both `I18nManager.allowRTL` and `forceRTL` from the resolved UI direction, including explicit LTR on an Arabic system. Reload only when the native layout direction must change; persist the direction-only restart intent and acknowledge it only after the next runtime's native direction matches. A still-mismatched bootstrap must show the localized explicit recovery, not automatically reload again or leave the splash blank.

`apps/mobile/plugins/with-app-locale-direction.js` keeps Android's application RTL capability enabled while leaving Expo Localization's static direction resources neutral (`unset`) and removing its iOS direction plist overrides. Do not reintroduce `supportsRTL`/`forcesRTL` preference options in the Expo Localization plugin: SDK 57's native `OnCreate` reapplies them on every React runtime and can overwrite the app's persisted selection, causing an endless reload/JSI teardown loop. This native contract requires an Android/iOS binary rebuild; unit mocks, an OTA, or a force-stop alone cannot repair an existing binary's overrides.

Native Intl is capability-based: a present `NumberFormat` can silently convert
hours/minutes to seconds, while `PluralRules` or `ListFormat` may be absent.
Shared duration formatting must preserve the requested numeric magnitude and unit
with bundled CLDR patterns and integer cardinal fallbacks; never instantiate an
optional constructor without checking it. Qualify the actual Release player bar,
not only Node formatting tests, because an uncaught render error terminates iOS.

Use React Native logical styles (`start`, `end`, `marginStart`, `marginEnd`, `paddingStart`, and `paddingEnd`) and `apps/mobile/src/components/ui/DirectionalIcons.tsx`. `apps/mobile/app.json` and `apps/mobile/locales/*.json` declare native locale metadata. Changing supported native locales or permission metadata requires a new binary; an OTA update is not sufficient.

### Desktop

Electron main initializes its own translator from `app.getPreferredSystemLanguages()`. Its settings snapshot persists both the UI preference and resolved locale. Menu, tray, updater, recovery, and main-process dialogs must not depend on the React renderer translator and must be rebuilt or refreshed after locale changes.

Context Inspector initial-state IPC and subscription updates must use the same
controller projection, including `uiLocale`. Returning the raw Activity Hub
snapshot from the initial request can race with a localized update and poison
the renderer's asynchronous locale initialization. The Desktop E2E gate asserts
the initial locale directly before exercising visible narration.

### Browser Extension

The sibling repository is released independently and must not import the main workspace through relative paths. Its source catalogs live under `apps/extension/src/locales/`; generated Chrome manifest resources live under `apps/extension/src/_locales/`. Keep runtime catalogs, native `_locales`, locale aliases, configuration defaults, and provider prompt mappings on the same 15-locale matrix.

Extension pages and isolated lookup overlays set their own `lang` and `dir`; they must not inherit an arbitrary host page's direction or font. Product UI errors remain localized safe copy, while provider details are diagnostics only.

## RTL and Mixed-Direction Rules

Arabic is a supported production locale, not only a metadata value.

- Semantic start/end layout and directional icons must mirror.
- Drawers, carousels, review pagers, swipe actions, and horizontal scrolling must interpret movement in logical direction.
- English learning passages, words, phonetics, code, and technical identifiers remain explicitly LTR inside RTL UI. On Web use a local `dir="ltr"`; on Mobile use an appropriate LTR `writingDirection` or layout direction.
- Use `dir="auto"` for unknown user-authored titles or mixed-language snippets when appropriate.
- Do not convert genuinely physical concepts: media rewind/forward, previous/next document page where the product defines physical order, charts, canvases, safe-area insets, and native desktop window controls require case-by-case handling.

## Adding or Changing a Production Locale

A locale change is incomplete until all applicable steps land together:

1. Add the locale descriptor, aliases, direction, and display-name message key in `packages/i18n/src/core/locale.ts`.
2. Author all 17 main catalog namespaces and update the reviewed source-equality allowlist.
3. Regenerate the main catalog registry and message-key types.
4. Extend Backend `SupportedLocale`, prompt-safe language instructions, schema tests, and generated API types.
5. Add Web PWA metadata and direction handling.
6. Add Expo native metadata and verify whether a new Mobile binary is required.
7. Add Desktop runtime coverage.
8. Add extension runtime catalogs, Chrome `_locales`, aliases, defaults, prompt mappings, and tests in the sibling repository.
9. For an RTL locale, complete logical-layout, icon, gesture, mixed-direction, and native-restart verification.
10. Run the release gates below.

## Verification Gates

Main locale and Backend contracts:

```bash
pnpm --filter @lumoralingo/i18n lint
pnpm --filter @lumoralingo/i18n typecheck
pnpm --filter @lumoralingo/i18n test
pnpm check:api-types
uv run pytest tests/test_language_schemas.py tests/test_practice_ai_service.py tests/test_voice_practice_service.py tests/integration/test_preferences_api.py
```

Web, Mobile, and Desktop:

```bash
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web lint
pnpm --filter @lumoralingo/web test
pnpm --filter @lumoralingo/web test:ui
pnpm --filter @lumoralingo/web build
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile test:jest
pnpm --filter @lumoralingo/desktop test:runtime-settings
```

Before final cross-frontend handoff, run `pnpm test:ci`. Run Web Playwright, Mobile Maestro, Desktop smoke/E2E, and native-device checks according to the changed behavior and the frontend/mobile testing playbook.

Extension, from `../lumoralingo-chrome-extension`:

```bash
pnpm typecheck
pnpm test:unit
pnpm build:extension
pnpm release:check
```

Do not run extension commands that rebuild `apps/extension/dist` concurrently. Run E2E and benchmark/release commands sequentially.
