# LumoraLingo Internationalization Architecture and Clean-Cut Migration Plan

**Date:** 2026-09-02

**Status:** Implemented; retained as a historical architecture and migration record, not current release sign-off

**Implementation update:** 2026-09-04

**Scope:** Backend, Web, Mobile, Desktop, and shared packages in the main repository, plus the sibling repository `../lumoralingo-chrome-extension`

**Production locale matrix:** `en-US`, `zh-CN`, `zh-TW`, `ja-JP`, `ko-KR`, `es-419`, `pt-BR`, `fr-FR`, `de-DE`, `ru-RU`, `ar-SA`, `hi-IN`, `id-ID`, `vi-VN`, and `th-TH`

**Migration strategy:** Clean cut. Implementation and review may be split into phases, but the work should merge into the mainline only after complete locale-matrix coverage and all protocol and platform gates pass. Do not retain a half-migrated copy path or a long-lived compatibility layer. The maintained operational contract is now in [`docs/playbooks/internationalization.md`](../playbooks/internationalization.md).

## 1. Decision Summary

LumoraLingo is in the right stage to establish i18n as infrastructure in one pass instead of scattering `t()` calls across a few pages:

1. Create a deep module, `@lumoralingo/i18n`, that owns locale negotiation, typed messages, formatting, and React integration.
2. Use `i18next` and `react-i18next` as the primary runtime. Mobile uses `expo-localization` only for platform locale detection. Dates, numbers, lists, and relative times use the standard `Intl` APIs through one project facade.
3. Keep `uiLocalePreference` completely independent from `learningLanguage`, explanation language, content language, TTS/ASR locale, and time zone.
4. Ship complete support for all 15 production locales. English remains the source locale and disaster fallback, but no production catalog may depend on normal-path English missing-key fallback.
5. Bundle translation resources with each application. Do not fetch them remotely or machine-translate them at runtime, so Mobile, Desktop, PWA, and the browser extension remain usable offline.
6. The Backend should normally return language-neutral stable error codes and structured parameters for client-side translation. Do not translate every Python exception or expose backend `detail` values directly to users.
7. Shared hooks, Current Activity narration, AUI, Desktop native menus and recovery pages, Mobile notifications, and PWA/Expo/Chrome manifests are all in scope. Migrating only React pages is insufficient.
8. The browser extension is an independent delivery unit. It owns a small bundled locale runtime, while manifest messages are generated as Chrome `_locales` resources.
9. `ar-SA` is a supported RTL locale. Web, Mobile, Desktop, and Extension must set direction correctly, use logical layout semantics, mirror directional controls, and isolate English learning content as LTR.
10. “Clean cut” means one complete release boundary, not one unreviewable giant commit.

## 2. Audit Scope and Method

The audit covered:

- the root workspace, Turbo configuration, package dependencies, and test entry points;
- Web bootstrap, Global Context, API clients, PWA manifest, pages, and components;
- Mobile root layout, preference persistence, Expo configuration, notifications, and React Native UI;
- Desktop main/preload/renderer processes, menus, tray, updater, startup recovery, and Context Inspector;
- shared hooks, error feedback, language models, and Current Activity narration;
- FastAPI error handling, preferences, AUI, and learning-language models;
- the sibling Chrome Extension manifest, Options page, content-script overlays, and build system;
- unit, behavior, Web E2E, Maestro, and Desktop E2E tests coupled to visible English copy.

The copy counts below come from heuristic AST and text scans. They represent an upper bound for migration scope, not a final translation-key count. Technical literals, protocol values, and content data must be removed through manual classification.

## 3. Pre-Migration Audit Baseline

The findings in this section describe the repository before the clean-cut migration. They are retained as historical evidence, not as the current operational contract.

### 3.1 No Existing i18n Foundation at Baseline

The current packages do not contain a unified implementation of:

- `i18next` or `react-i18next`;
- FormatJS or `react-intl`;
- Lingui;
- `expo-localization`;
- consistent `Accept-Language` or `Content-Language` handling;
- `uiLocale` or an equivalent UI-locale preference model.

Static entry points also hard-code languages:

- `apps/web/index.html`: `lang="en"`;
- `apps/desktop/src/renderer/index.html`: `lang="en"`;
- `apps/desktop/src/renderer/context-inspector/index.html`: `lang="zh-CN"`;
- Extension Options: `lang="en"`.

### 3.2 Main-Repository Copy Scale

| Area                 | Candidate copy nodes |   Distinct candidates | Production files |
| -------------------- | -------------------: | --------------------: | ---------------: |
| Web                  |                2,119 |                 1,723 |              174 |
| Mobile `app/` routes |                  287 |                   239 |               16 |
| Mobile `src/`        |                1,297 |                 1,114 |              110 |
| Desktop              |                   53 |                    43 |               10 |
| Shared packages      |                  151 |                   146 |               20 |
| **Heuristic total**  |            **3,907** | Not directly additive |          **330** |

High-density areas include:

- Web `SettingsPage.tsx`, Podcast, Source Library, and Player panels;
- Mobile Settings, Voice Lab, Podcast Home, and navigation;
- error and empty-state copy returned by shared hooks;
- `packages/shared/src/currentActivity/narration.ts`, where most narration is fixed Simplified Chinese.

### 3.3 The Browser Extension Is Also a Large Independent UI

The current `../lumoralingo-chrome-extension` repository has:

- a fixed-English manifest name, description, and action title;
- no `default_locale`, `_locales`, `__MSG_*__`, or `chrome.i18n.getMessage` integration;
- approximately 216 candidate visible text or accessibility attributes in Options HTML alone;
- approximately 1,405 candidate nodes and 824 distinct candidates from a rough scan of 65 production JS/TS files;
- substantial runtime-composed copy in the lookup popup, caption history, Options, History, and diagnostics panel;
- `targetLanguage: "zh-Hans"`, which controls translation or AI output rather than extension UI locale.

If the product scope includes the existing browser extension, locale support in the main repository while the extension remains English-only cannot be considered complete i18n support.

### 3.4 Existing `language` Fields Mix Different Semantics

At least the following concepts currently coexist:

| Concept                             | Current example                           | Correct role                                      |
| ----------------------------------- | ----------------------------------------- | ------------------------------------------------- |
| UI locale                           | Not currently modeled                     | Menus, buttons, errors, dates, and number display |
| Learning target language            | `learningLanguage = "en"`                 | Language the user is learning                     |
| Teaching feedback mode              | `feedback_language in {zh, en, mixed}`    | Target, support, or bilingual explanation mode    |
| Content language                    | Podcast/EPUB/source `language`            | Original content metadata                         |
| Speech recognition/synthesis locale | `en-US`, voice-profile locale             | ASR/TTS model and pronunciation                   |
| Translation target language         | Extension `targetLanguage = "zh-Hans"`    | Translation or AI-output target                   |
| Time zone                           | `Intl.DateTimeFormat().resolvedOptions()` | Time calculation and display                      |

In particular:

- `packages/shared/src/language/learningLanguage.ts` currently registers only English;
- Web, Mobile, shared preferences, and Backend schemas normalize `learningLanguage` to `en`;
- `feedback_language` combines a language and a bilingual mode in one enum;
- Sentence Study and Lookup contain names such as `chinese_deep` and `Deep Dive (CN)` that hard-code Chinese into a teaching strategy.

Reusing any of these fields as the UI locale would cause an interface-language switch to change learning content, AI prompts, or pronunciation models unexpectedly.

### 3.5 Formatting Is Scattered Through Business Components

Production frontends contain at least 37 direct `toLocale*` or `Intl.*` calls, including:

- Podcast dates fixed to `en-US`;
- Desktop Inspector times fixed to `zh-CN`;
- other pages using `undefined`, which follows the device locale rather than the selected application locale;
- file sizes, minutes/hours, plurals, and units assembled through string concatenation;
- valid `en-US` speech locales for English TTS/ASR, which must not be bulk-replaced with the UI locale.

### 3.6 The Error Protocol Is a Critical i18n Prerequisite

The Backend currently has approximately 396 `HTTPException(...)` calls. A heuristic classification found:

- 236 constant details;
- 98 values derived directly from `str(...)`;
- 20 f-strings;
- 19 dictionaries;
- a small number of other expressions.

For ordinary 4xx `HTTPException` values, `app/app_factory.py` places `str(exc.detail)` into the response `message`. Validation errors also include Pydantic's English `msg`. `packages/api/src/auth.ts` then prefers `detail` or `message` as `ApiError.message`.

Some Web paths already use `actionFailureFeedback` to avoid leaking raw errors, but Mobile and Extension paths still read `Error.message`, and the shared helper itself returns fixed English product copy. Under the repository's existing user-feedback contract, unknown backend, native, or provider text must not become product copy. The i18n migration must make this boundary explicit.

### 3.7 Shared and Cross-Process Copy Must Not Be Missed

Special handling is required for:

- fixed-English output from `packages/shared/src/utils/actionFailureFeedback.ts`;
- fixed-English error and empty-state copy returned by multiple shared view-model hooks;
- fixed-Chinese narration from `packages/shared/src/currentActivity/narration.ts`, consumed by the Desktop Activity Hub;
- fixed-English labels, Markdown, and `fallback_text` sent by Python AUI renderer/vocabulary/demo code, with some paths also concatenating `str(e)`;
- Desktop main-process menus, tray, updater, startup errors, file dialogs, and recovery pages that cannot rely on a React provider;
- scheduled Mobile local notifications that freeze their translated title and body at scheduling time;
- system notifications sent from Web to Desktop that also contain hard-coded copy.

### 3.8 Styling Was Not RTL-Ready at Baseline

A rough scan found:

- approximately 407 physical-direction class/style candidates in Web;
- approximately 183 Mobile uses of `left`, `right`, `marginLeft`, `paddingRight`, and similar properties;
- widespread `uppercase` and large `letter-spacing` treatments on UI copy;
- explicit Inter, Merriweather, and JetBrains Mono loading on Mobile, leaving Chinese to font fallback;
- no clear separation between English learning-content typography and UI typography.

This baseline made Arabic a release blocker: setting `dir` alone would not have made the interface genuinely RTL-capable. The implementation therefore includes logical layout conversion, direction-aware icons and gestures, Mobile restart behavior, and explicit LTR isolation for English learning content.

### 3.9 Tests Are Heavily Coupled to English Copy

The heuristic upper bound for text-sensitive test actions and assertions is:

| Test layer           | Candidates | Files |
| -------------------- | ---------: | ----: |
| Web unit/behavior    |      3,258 |   137 |
| Web E2E              |        538 |    13 |
| Mobile unit/behavior |      2,327 |   108 |
| Mobile Maestro       |        637 |    21 |
| Desktop scripts/E2E  |        461 |    28 |

Keeping `en-US` rendering stable during migration preserves much of the existing suite, but test bootstrap must pin the locale explicitly instead of depending on the developer machine's language.

## 4. Target Language Model

### 4.1 Canonical Terms

```ts
type SupportedUiLocale =
  | "en-US"
  | "zh-CN"
  | "zh-TW"
  | "ja-JP"
  | "ko-KR"
  | "es-419"
  | "pt-BR"
  | "fr-FR"
  | "de-DE"
  | "ru-RU"
  | "ar-SA"
  | "hi-IN"
  | "id-ID"
  | "vi-VN"
  | "th-TH";
type UiLocalePreference = "system" | SupportedUiLocale;
type TextDirection = "ltr" | "rtl";
```

The system keeps these independent fields:

- `uiLocalePreference`: the user's selection, including `system`;
- `resolvedUiLocale`: the supported BCP 47 locale resolved for the current process;
- `learningLanguage`: the learning target language, currently still `en`;
- `explanationLocale`: the support/explanation locale, for example `zh-CN`;
- `feedbackMode`: `target | explanation | bilingual`;
- `contentLanguage`: the material's original language;
- `speechLocale`: the ASR/TTS locale;
- `timeZone`: an IANA time zone;
- region and unit preferences: separate future settings that must not be inferred from UI language.

### 4.2 Clean Up Existing Teaching Fields

Because the product is not yet public, complete the following semantic cleanup now:

| Old value or field            | New model                                                     |
| ----------------------------- | ------------------------------------------------------------- |
| `feedback_language = "en"`    | `feedbackMode = "target"`                                     |
| `feedback_language = "zh"`    | `feedbackMode = "explanation"`, `explanationLocale = "zh-CN"` |
| `feedback_language = "mixed"` | `feedbackMode = "bilingual"`, `explanationLocale = "zh-CN"`   |
| `chinese_deep`                | `deep` plus an explicit `explanationLocale`                   |
| Profile `label: "English"`    | Stable language code plus a UI message key                    |

`feedback_language` is stored in a dedicated database table, so this change requires an Alembic data migration. `uiLocalePreference` can be added to the existing JSON/JSONB preference allowlist without a new database column, but Backend Pydantic schemas, Shared, Store, and generated API types must all be updated.

Source-specific dictionary fields such as `definition_cn` do not need to be renamed for UI i18n. They are content data, not interface copy.

### 4.3 Confirmed Progressive-Explanation Contracts

Preserve each learning flow's existing stage count rather than forcing them into one model for i18n:

| Flow                                  | Stage contract                                                                                                              |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Sentence Study / Sentence Review      | Keep four stages. Stages 1-3 use `learningLanguage`; Stage 4 uses `explanationLocale`.                                      |
| Reading Sentence Inspector            | Keep three stages. Stages 1-2 use `learningLanguage`; Stage 3 uses `explanationLocale`.                                     |
| Reading word/phrase Contextual Lookup | `default` and `simple` use `learningLanguage`; rename `chinese_deep` to language-neutral `deep`, using `explanationLocale`. |
| Voice Practice fallback               | Replace `EXPLAIN_CN` with a language-neutral support-language explanation stage using `explanationLocale`.                  |

“Uses a language” here is a generated-content contract. Stage labels, buttons, loading states, and errors remain translated through `uiLocale`. For a new user, resolve and persist `explanationLocale` from the system language once, then allow it to change independently from `uiLocale`.

The current Reading UI exposes only three stages and labels Stage 3 as a Chinese explanation, while Backend `SIMPLIFY_PROMPTS["stage3"]` explicitly requests English and the actual Chinese prompt is Stage 4. This existing contract mismatch must be fixed during migration rather than merely translating its label.

## 5. Target Architecture

```mermaid
flowchart TB
  subgraph Platform[Platform adapters]
    WEB[Web navigator + bootstrap storage]
    MOB[Expo Localization + MMKV]
    DESK[Electron preferred languages + settings snapshot]
    EXT[Chrome locale + extension storage]
  end

  PREF[uiLocalePreference\naccount sync + local bootstrap mirror]
  CORE[Locale Coordinator\nresolve / switch / lang / dir]
  MSG[Typed Message Runtime\ni18next core]
  FMT[Intl Formatting Facade]
  CAT[Bundled Catalogs\n15 production locales]
  UI[Web / RN / Desktop / Extension presentation]
  API[Language-neutral API errors\nexplicit locale only where needed]

  WEB --> CORE
  MOB --> CORE
  DESK --> CORE
  EXT --> CORE
  PREF --> CORE
  CORE --> MSG
  CORE --> FMT
  CAT --> MSG
  MSG --> UI
  FMT --> UI
  API --> UI
```

The core principle is late translation:

```text
stable domain code / enum / message descriptor + source data
                                |
                                v
                 presentation seam nearest the user
                                |
                                v
                       copy for current locale
```

Never persist translated strings in the database, React Query cache keys, Zustand state, analytics events, Activity Facts, or protocol enums.

## 6. Technology Choice

### 6.1 Recommended Stack

Main repository:

- `i18next`: core message runtime shared across Browser, Node/Electron, and React Native;
- `react-i18next`: React bindings for Web and Mobile;
- `expo-localization`: platform and application locale detection on Mobile;
- ECMA-402 `Intl`: dates, numbers, lists, relative times, plurals, and collation;
- add only missing `Intl.PluralRules` or similar polyfills at the Mobile entry point, based on real-device capability tests rather than loading them preemptively.

Explicitly do not use:

- `i18next-browser-languagedetector`: account switching, anonymous bootstrap, Desktop local-only mode, and custom precedence require project-owned negotiation;
- `i18next-http-backend`: resources must be bundled for offline applications;
- runtime machine translation: it is untestable, unreviewable, unavailable offline, and can change product semantics.

### 6.2 Alternatives

| Option                      | Advantages                                                                                     | Cost in this project                                                                                 | Decision           |
| --------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------ |
| i18next + react-i18next     | Shared React/RN/Node core; mature namespaces, fallback, and live switching; no compiler macros | Requires project-owned strict catalog and placeholder checks                                         | **Recommended**    |
| FormatJS / react-intl       | Strong ICU MessageFormat and formatting; mature CLI                                            | More wrapping for namespaces, loading, and non-React Electron main; platform adapters still required | Viable alternative |
| Lingui                      | Strong extraction, compile, and pseudo-locale workflow                                         | Adds a compile chain and Metro/Babel integration to an already customized Mobile stack               | Not preferred      |
| Custom React Context + JSON | Small initial implementation                                                                   | Rebuilds plurals, fallback, concurrent switching, Node support, types, and tooling                   | Reject             |
| Backend-translated UI       | Superficially simpler clients                                                                  | Breaks offline use, complicates caching, leaks errors, and cannot cover WebSocket/local UI/Extension | Reject             |

Choosing i18next does not mean exposing all of its details to business code. `@lumoralingo/i18n` must remain a deep module so pages depend on project interfaces and the runtime can be replaced later.

## 7. `@lumoralingo/i18n` Module Design

### 7.1 Proposed Layout

```text
packages/i18n/
  package.json
  src/
    core/
      locale.ts
      messageDescriptor.ts
      preferenceStorage.ts
      runtime.ts
    formatting/
      index.ts
    react/
      I18nProvider.tsx
      useI18n.ts
    locales/
      en-US/
        activity.json
        aui.json
        auth.json
        common.json
        content.json
        desktop.json
        diagnostics.json
        dictionary.json
        errors.json
        learning.json
        navigation.json
        player.json
        podcast.json
        reading.json
        settings.json
        sources.json
        voice.json
      <14 other production locales>/
        ...matching 17 namespaces
    generated/
      message-keys.ts
    catalogs.ts               # generated registry
    index.ts
  scripts/
    check-catalogs.mjs
    check-product-copy.mjs
    generate-catalog-registry.mjs
    generate-message-keys.mjs
    source-equality-allowlist.json
```

Implemented subpath exports:

- `@lumoralingo/i18n`: pure core, locale, descriptor, and formatter APIs;
- `@lumoralingo/i18n/react`: React provider and hooks;
- `@lumoralingo/i18n/testing`: isolated test runtime and pseudo-locales.

The root core must not depend on Expo, Electron, DOM, API, or Store. Platform detection belongs in app-level adapters.

### 7.2 Project Interface Sketch

```ts
export interface MessageDescriptor<K extends MessageKey = MessageKey> {
  id: K;
  values?: Readonly<Record<string, string | number | Date>>;
}

export interface LocaleResolution {
  preference: UiLocalePreference;
  locale: SupportedUiLocale;
  direction: TextDirection;
}

export function resolveUiLocale(input: {
  preference: UiLocalePreference;
  preferredLanguages: readonly string[];
}): LocaleResolution;

export interface I18nRuntime {
  readonly locale: SupportedUiLocale;
  formatMessage(descriptor: MessageDescriptor): string;
  changeLocale(locale: SupportedUiLocale): Promise<void>;
  formatInstant(value: Date | string, options?: InstantFormatOptions): string;
  formatCalendarDate(value: PlainDateLike, options?: DateFormatOptions): string;
  formatNumber(value: number, options?: NumberFormatOptions): string;
  formatRelativeTime(value: number, unit: Intl.RelativeTimeFormatUnit): string;
  formatList(values: readonly string[]): string;
  formatDuration(seconds: number): string;
  formatFileSize(bytes: number): string;
}
```

Business components may use the project's typed `t` hook. Cross-platform shared logic should return a `MessageDescriptor` or stable category/code instead of an already translated string.

### 7.3 Runtime Constraints

- Use one production instance per browser window, Mobile JS runtime, and Electron main process.
- Create an isolated instance for each test to avoid cross-test contamination.
- Bundle all resources and await initialization during startup.
- In React, set `escapeValue: false` and rely on React escaping. Non-React DOM must use `textContent`; translator-provided HTML is forbidden.
- Use `fallbackLng = "en-US"` only for disaster recovery. CI must prove every production locale has complete namespace, semantic-key, placeholder, and locale-specific plural coverage.
- Enable strict key checks. Dynamic keys must use explicit typed maps; do not write `t("status." + status)`.
- Cache formatter instances by locale and options rather than constructing new `Intl.*Format` objects during each render.

## 8. Locale Negotiation, Synchronization, and Switching

### 8.1 Normalization Rules

Canonicalize every external language tag as BCP 47 before applying product support mappings:

- preserve an exact supported product tag;
- map `en-*` to `en-US`;
- map `zh-CN`, `zh-SG`, and `zh-Hans*` to `zh-CN`;
- map `zh-TW`, `zh-HK`, `zh-MO`, and `zh-Hant*` to the independent `zh-TW` catalog;
- map other supported language variants by language to the product locale: Japanese, Korean, Latin American Spanish, Brazilian Portuguese, French, German, Russian, Arabic, Hindi, Indonesian, Vietnamese, or Thai;
- normalize external underscores before matching. Product protocols and preferences always store BCP 47 hyphenated tags; Chrome `_locales` directory names use Chrome's underscore convention where required.

### 8.2 Startup Precedence

Use this common precedence:

1. explicit `uiLocalePreference` cached for the active account;
2. explicit selection in the anonymous/device bootstrap mirror;
3. ordered platform preferred languages when preference is `system`;
4. `en-US`.

Behavior rules:

- `system` is a synchronized preference, but each device resolves its own system language;
- any explicit supported locale selection synchronizes with the account;
- every explicit user change updates both the local bootstrap mirror and active-account preferences;
- resolve locale again after login, adding an account, switching accounts, or removing the active account;
- when a new account has no remote preference, it may adopt the explicit pre-login local choice so a Chinese login page does not switch abruptly to English after authentication;
- send only the single resolved supported locale in `Accept-Language`, not the complete `navigator.languages` list, to reduce fingerprinting information.

### 8.3 Atomic Switching

Treat a locale switch as one coordinated operation:

1. update the i18n runtime;
2. update `lang` and `dir` on the Web or Extension root;
3. persist the preference;
4. recreate locale-sensitive memoized values and caches;
5. rebuild Desktop application menus, tray, updater, and native-dialog presenters;
6. update the Android notification-channel name and cancel/reschedule local reminders on Mobile;
7. for genuinely locale-varying API responses, include locale in the query key before refetching;
8. retain learning and media state that is not locale-sensitive.

## 9. Catalog and Copy Rules

### 9.1 Key Rules

Use stable semantic keys rather than English source text:

```text
common.actions.retry
settings.language.followSystem
errors.auth.sessionExpired.title
podcast.feed.empty.filtered
currentActivity.ongoing.readingWithTitle
```

Requirements:

- keys express product semantics, not component filenames or the current English sentence;
- represent one complete semantic thought as one message whenever possible; do not concatenate translated fragments;
- use named interpolation such as `{{count}}` and `{{title}}`, never positional arguments;
- use i18next v4 and `Intl.PluralRules` categories rather than `count === 1` branches;
- never translate usernames, material titles, filenames, dictionary terms, or URLs; interpolate them safely;
- brand names, protocol values, and provider names may be allowlisted;
- rich text may use controlled React component slots, but catalogs may not inject arbitrary HTML;
- `aria-label`, `accessibilityLabel`, hints, placeholders, empty states, toasts, dialogs, and notifications must also come from catalogs.

### 9.2 The English Catalog Is the Source Template

- `en-US` defines the complete key and placeholder shape.
- Every other production locale must match semantic base keys and provide plural categories required by its own CLDR rules.
- JSON catalogs support a future TMS; generate TypeScript key types and never hand-edit generated files.
- Assign an owner and terminology context to each namespace.
- Maintain locale-specific terminology guidance for product terms such as Sentence Study, Collocation, Live CC, Review, Wordbook, and Source, including which names remain English.

### 9.3 Content That Must Not Be Translated

- API paths, error codes, enums, analytics events, and diagnostic events;
- backend logs, stack traces, provider IDs, and model IDs;
- importable JSON/CSV field names and backup schemas;
- user content, book and program titles, captions, and dictionary bodies;
- English learning material and pronunciation text;
- technical identifiers that Advanced diagnostics must display verbatim.

Developer and diagnostic pages may use explicit allowlists, but ordinary product pages must not be covered by broad exemptions.

## 10. Platform Implementation

### 10.1 Web

Change startup to:

```text
read bootstrap locale preference
-> negotiate against navigator.languages
-> initialize i18n with bundled resources
-> set <html lang/dir>, title, and manifest link
-> initialize theme/auth/renderer
-> createRoot
```

Requirements:

- complete initialization before the first React paint in `apps/web/src/main.tsx` to prevent language flash;
- place the I18n Provider above the Error Boundary, Toast system, Router, and every lazy route;
- let `GlobalContext` store only the preference rather than implementing its own translation runtime;
- move direct `toLocale*` calls and minute/file-size concatenation into the formatter facade;
- generate one localized PWA manifest per production locale and change `<link rel="manifest">` on locale switch;
- keep routes, URLs, and test IDs stable and untranslated;
- include locale in React Query keys for locale-sensitive API responses, while preferring locale-neutral business APIs.

### 10.2 Mobile / Expo

Requirements:

- add the `expo-localization` version aligned with Expo SDK 57;
- declare all 15 production locales through Expo configuration so iOS and Android per-app language settings expose supported choices;
- add native `locales` files to app configuration for display metadata and system-permission copy;
- enable mixed localizations on iOS according to Expo guidance;
- add i18n initialization to the splash gate and hide the splash only after `fontsLoaded && authInitialized && i18nInitialized`;
- Android may change the system or app locale without restarting. React to locale-hook updates only when preference is `system`;
- translate local-notification titles, bodies, and Android channel names when scheduling, and reschedule them after a locale change;
- runtime JS catalogs can ship through OTA updates, while native permission descriptions, supported locales, and app metadata require a new binary; release procedures must distinguish them;
- verify required `Intl` capabilities on Hermes devices and polyfill only missing features;
- use reliable system CJK fallback or an explicit CJK UI font. Keep Merriweather and other English fonts for English learning content rather than forcing them onto Chinese UI.

### 10.3 Desktop / Electron

Desktop has both React renderer and Node main-process surfaces:

- after `app.ready`, resolve the system locale through `app.getPreferredSystemLanguages()`;
- add preference and resolved-locale mirrors to `DesktopSettingsSnapshot` so main can show the correct language when the Web renderer is unavailable;
- route application menus, custom macOS edit-menu labels, tray, auto-updater, startup/relaunch dialogs, export dialogs, and startup recovery through a main-process translator;
- rebuild menus and tray on locale changes rather than relying only on React rerendering;
- make Context Inspector static copy, time formatting, and shared narration locale-aware;
- prefer Electron native roles for system-provided labels and translate only custom product actions;
- keep startup recovery independently localizable when the main Web application fails to load; it cannot depend on the renderer provider;
- send localized safe copy or message descriptors from the renderer to OS notifications, never raw backend errors.

### 10.4 Chrome Extension

The extension must not import a sibling main-repository package through relative paths. It is independently built and released.

Recommended implementation:

- use the small extension-local bundled runtime and catalogs that follow the same locale matrix, key, and validation rules;
- add `default_locale` to the manifest and generate Chrome `_locales/*/messages.json` resources for all production locales, using `__MSG_*__` for the name, description, action title, and context-menu copy;
- generate manifest-only Chrome messages from the runtime catalogs so one extension does not maintain two translation sources;
- localize Options and History HTML through `data-i18n` or safe startup-time assignment, hiding the main UI until initialization completes to avoid English flash;
- set `lang`, `dir`, and UI font explicitly on the content-script host or shadow root because overlays run inside arbitrary sites and must not inherit page language; content phrases may use `dir="auto"`;
- localize service-worker context menus, badge titles, and similar surfaces through the Chrome locale adapter;
- allow an explicit account locale to control extension runtime UI, while manifest copy still follows browser UI language because of Chrome platform constraints;
- keep `targetLanguage` as translation/AI output language rather than reusing UI locale;
- use provider and backend raw errors only for classification and diagnostics, never directly in popup titles or product copy.

## 11. Backend, API, and Streaming Protocols

### 11.1 Target Error Envelope

Use a common envelope such as:

```json
{
  "error": "podcast.feed.invalid",
  "message": "Safe English diagnostic fallback",
  "params": {
    "maxBytes": 5242880
  },
  "retryable": false,
  "request_id": "..."
}
```

Rules:

- `error` is a stable, enumerable, untranslated code;
- `params` contains only schema-validated or allowlisted non-sensitive display parameters;
- `message` is a safe English fallback for logs and unknown clients, not the source of normal product UI copy;
- `request_id` may be shown as a support code;
- never expose Pydantic validation `msg`, file paths, provider details, or `str(exc)` directly.

`ApiError` should retain:

- `status`;
- `code`;
- `params`;
- `retryable`;
- `requestId`;
- original safe detail for diagnostics only.

The shared error classifier returns a stable `ActionFailureCategory` or descriptor. Web, Mobile, Desktop, and Extension translate it at the presentation seam. Known domain codes can produce precise recovery actions; unknown codes use an operation-specific safe fallback.

### 11.2 Migrate `HTTPException`

During the clean-cut phase, audit every product route:

1. business services throw `ApplicationError` or domain errors;
2. routers only map stable codes and statuses;
3. remove `HTTPException(detail=str(exc))` from product paths;
4. map validation UI by field and error type, with a safe generic fallback for unknown cases;
5. add contract tests proving envelopes do not leak paths, URLs, stacks, or provider messages;
6. run `pnpm turbo gen:types` to update generated types.

Backend logs, local CLI errors, and development diagnostics do not need product-locale translations.

### 11.3 `Accept-Language` and Caching

- Inject the single resolved locale through the common API request builder.
- `AuthService.setRequestHeadersProvider` can evolve into composable providers, but login, registration, registration status, and raw fetches bypassing `authFetch` must also use the common contract.
- Browser WebSockets cannot set arbitrary headers. A protocol that needs locale must include `ui_locale` explicitly in a versioned hello or session-start payload.
- Long-running jobs, queues, notifications, and streams snapshot locale when they start rather than reading a changed account setting midway through execution.
- Return `Content-Language` and `Vary: Accept-Language` only when a response genuinely varies by that header.
- Every locale-varying server or PWA cache key must include locale.
- AI and teaching caches use `learningLanguage`, `explanationLocale`, and `feedbackMode`; they must not key only on `uiLocale`.

### 11.4 AUI

For deterministic AUI chrome, prefer a protocol-level message descriptor:

```json
{
  "message": {
    "id": "dictionary.lookup.loading",
    "values": { "term": "subtle" }
  }
}
```

- Translate at the final presentation seam when the client supports descriptors.
- Learning stories, explanations, and dictionary bodies remain textual content with an explicit content or explanation language.
- Legacy fallbacks retain only protocol-required safe English copy and never concatenate `str(e)`.
- Do not manually maintain duplicate catalogs in Python and TypeScript for the same AUI labels.

## 12. Shared-Module Migration Boundaries

### 12.1 Shared Hooks

Shared view models remain pure business logic:

```ts
// Not recommended
return { error: "We couldn't load this podcast." };

// Recommended
return {
  failure: {
    title: { id: "errors.podcast.load.title" },
    message: { id: "errors.podcast.load.message" },
    category: "service",
  },
};
```

Platforms may share descriptors, but translation occurs at Web or Mobile render, toast, and dialog boundaries.

### 12.2 Current Activity

Current Activity domain, activity, Fact, Pattern, and resource structures remain language-neutral. Replace the existing fixed-Chinese narrator through one of these approaches:

1. **Recommended:** produce `MessageDescriptor + values`, then translate in Desktop Inspector;
2. if `text` must remain temporarily, inject a translator into `createActivityNarrationProjector` and recreate the projector when locale changes.

The first approach better preserves the existing rule that structure is the primary contract and narration is a temporary projection. It also avoids generating locale-specific prose in Desktop main before the renderer can switch locale. E2E tests should verify semantic descriptors and representative final localized text instead of treating a sentence in one language as protocol identity.

### 12.3 State and Analytics

The following remain stable and untranslated:

- Activity `domain`, `activity`, `type`, and `kind`;
- analytics event names and property enums;
- route IDs, source IDs, and review statuses;
- API codes and cache keys.

Presentation code maps these stable values to typed keys through explicit maps.

## 13. Typography, Direction, and Accessibility

### 13.1 Fonts

Establish two semantic font roles:

- `font.ui`: a locale-appropriate system UI stack with reliable glyph coverage for every supported script;
- `font.learningContent`: Merriweather or the existing reading font optimized for English content.

Switching the UI to Chinese must not alter English learning-content typography, and Chinese buttons must not use an English font with missing glyphs or unsuitable metrics.

### 13.2 Text Expansion

Remove during migration:

- fixed-width buttons and forced single-line truncation;
- `uppercase` applied to whole translated messages;
- English-style letter spacing applied indiscriminately to CJK, Arabic, Devanagari, or Thai copy;
- layouts decided by string length;
- `left` and `right` used to represent logical start and end.

### 13.3 RTL Boundary

Arabic is part of the production locale matrix, so RTL behavior is a release contract:

- Web and Extension set `lang` and `dir` on their HTML or isolated overlay root;
- semantic layout uses logical start/end properties, while genuinely physical media, page, canvas, chart, and native-window controls remain physical;
- back, forward, disclosure, and other semantic directional icons mirror through shared wrappers;
- swipe rails, review pagers, drawers, and inline horizontal scrolling interpret movement in logical direction;
- Mobile uses `I18nManager.allowRTL` and `forceRTL`, then reloads only when native layout direction must change;
- English learning passages, tokens, pronunciation text, and code-like diagnostics explicitly remain LTR inside an Arabic UI;
- the `ar-XB` pseudo-bidi locale remains useful for development, but real `ar-SA` catalogs and platform tests are the production proof.

## 14. Tooling and Gates

Add `lint:i18n` with at least these checks:

1. every locale has semantic base-key parity with `en-US` and the plural categories required by its own CLDR rules;
2. placeholder names and counts match;
3. plural structures are valid;
4. no translation is empty;
5. unapproved dynamic keys are forbidden;
6. production locales have no missing keys;
7. JSX/RN Text, titles, placeholders, ARIA/accessibility attributes, toasts, dialogs, notifications, and Desktop menus contain no unapproved hard-coded product copy;
8. shared view models do not return unapproved final product strings;
9. `toLocale*` and direct user-facing `Intl.*` calls are limited to the formatter module and explicit time-zone or speech allowlists;
10. Chrome manifest `_locales` output matches its source catalog;
11. translations contain no HTML;
12. generated catalog typings are current.

Implementation guidance:

- use a TypeScript AST script in the main repository for Web, Mobile, Desktop, and Shared, with an additional Web ESLint rule if useful for fast feedback;
- add an extension-local AST check to `release:check`;
- require precise allowlists with documented reasons rather than skipping entire directories;
- integrate the guard with root `test:ci`, package scripts, and pre-commit touched-path selection.

## 15. Test Strategy

### 15.1 Catalog Contract Tests

Cover:

- semantic message-key parity and locale-specific plural categories;
- placeholder parity;
- plural/category validity;
- the BCP 47 alias and negotiation table;
- missing keys failing in development and using a safe production fallback;
- `en-XA` expansion pseudo-locale and `ar-XB` bidi pseudo-locale;
- formatter golden tests under fixed locales and time zones;
- HTML and script-injection safety.

### 15.2 Component and Behavior Tests

- Default test providers pin `en-US` and UTC or another fixed time zone.
- Preserve existing English accessibility assertions so migration does not alter behavior.
- Add representative LTR, CJK, complex-script, and RTL cases for shared UI primitives and critical states.
- Test locale-specific plurals, interpolation, long titles, CJK wrapping without spaces, and Arabic direction.
- Define and test whether open toasts, dialogs, and menus update on locale change or close and reopen under an explicit policy.

### 15.3 End-to-End Matrix

| Scenario                           | Web          | Mobile           | Desktop             | Extension                      |
| ---------------------------------- | ------------ | ---------------- | ------------------- | ------------------------------ |
| First launch with system locale    | Required     | Required         | Required            | Required                       |
| Manual production-locale switching | Required     | Required         | Required            | Required                       |
| Persistence across restart         | Required     | Required         | Required            | Required                       |
| Account switching                  | Required     | Required         | Required            | Required when signed in        |
| Offline cold start                 | PWA required | Required         | Local-only required | Required                       |
| Error fallback hides raw detail    | Required     | Required         | Required            | Required                       |
| Dates, numbers, and plurals        | Required     | Required         | Required            | Required                       |
| OS/native menus or notifications   | N/A          | Required         | Required            | Manifest/context menu required |
| Pseudo-locale visual pass          | Storybook    | Storybook/device | Renderer            | Options/overlay                |

Critical user journeys include login, navigation, settings, Reading and lookup, Sentence Study, Review, Podcast, Audiobook, Visual Reading, Voice, error recovery, and notifications.

## 16. Clean-Cut Implementation Sequence

### Phase 0 — Freeze Product Decisions and Build a Precise Inventory

Deliverables:

- confirm the complete 15-locale production matrix;
- confirm `zh-TW` as independent Traditional Chinese support and `ar-SA` as genuine RTL support;
- confirm Extension is part of the same release gate;
- generate a reproducible copy inventory and manually classify UI copy, content, technical literals, and brands;
- establish a Chinese glossary, tone guide, and owners;
- prevent new hard-coded copy on the migration branch.

Exit criteria: every surface and owner is inventoried, with zero unclassified candidates.

### Phase 1 — Establish the i18n Deep Module

Deliverables:

- `packages/i18n`, catalog structure, typed keys, and formatters;
- locale negotiation and alias tests;
- Web, Mobile, and Desktop platform adapters;
- pseudo-locales;
- catalog and AST guards;
- fixed-locale test helpers.

Exit criteria: a minimal example can switch locales on all three primary platforms without first-paint language flash, and CI rejects missing keys and new bare copy.

### Phase 2 — Correct the Language Domain Model and Error Protocol

Deliverables:

- synchronized `uiLocalePreference` with account-switch behavior;
- separate `learningLanguage`, `explanationLocale`, and `feedbackMode`;
- clean migration of `feedback_language` and `chinese_deep`;
- structured `ApiError`;
- stable product-route error codes;
- shared action failures represented as descriptors/categories;
- locale contracts for AUI and asynchronous/WebSocket flows.

Exit criteria: no client needs raw `Error.message` or `detail` to choose user-facing copy, and changing UI language does not change learning, translation, or speech language.

### Phase 3 — Complete Platform Shells

Deliverables:

- Web bootstrap, HTML `lang`/`dir`, and PWA metadata;
- Mobile splash gate, Expo locales, system permissions, and notification rescheduling;
- Desktop main translator, settings mirror, menu/tray/updater/recovery/Inspector;
- Extension manifest `_locales`, Options/History bootstrap, and content-overlay locale isolation.

Exit criteria: even while business pages remain on the migration branch, every startup, failure, and OS-level surface follows the shared contract.

### Phase 4 — Migrate Copy in Dependency Order

Recommended order:

1. shared descriptors, base UI primitives, toast/dialog/error boundaries;
2. Auth, Navigation, and Settings;
3. Reading, Dictionary, Sentence Study, and Review;
4. Podcast, Audiobook, and Unified Player;
5. Visual Reading, Voice, and Performance;
6. visible Debug/Diagnostics chrome;
7. Extension lookup surface, caption history, Options, and History.

Each domain wave completes together:

- English extraction and editorial cleanup;
- reviewed `zh-CN` translation;
- formatter migration;
- unit and behavior tests;
- Storybook or pseudo-locale visual review;
- zero remaining hard-coded inventory.

Do not replace all English with keys and wait weeks to add Chinese. That creates an unverifiable intermediate state.

### Phase 5 — Full Verification and Cutover

Deliverables:

- end-to-end critical journeys across the source locale plus representative CJK and RTL locales;
- offline, account-switch, system-locale, notification, Desktop-menu, and Extension-manifest verification;
- `pnpm turbo gen:types` and the API type gate;
- the full main-repository gate matching all touched areas;
- Extension `pnpm release:check`;
- native binary validation rather than treating OTA-only tests as proof of Expo metadata behavior;
- removal of old label constants, fallback-literal parameters, and temporary allowlists;
- a short i18n contract in `AGENTS.md` and a dedicated i18n playbook.

Exit criteria: merge and release as one complete boundary only after the full Definition of Done passes, with no official “only some pages support Chinese” state.

## 17. Definition of Done

This is the original acceptance checklist, not a live release-status tracker.
Use the maintained playbook's gates and the candidate release's evidence for
current sign-off; unchecked boxes here do not establish a current failure.

- [ ] All 15 production catalogs have 100% semantic-key and placeholder parity, with valid locale-specific plural categories.
- [ ] Web, Mobile, Desktop, and Extension select the correct locale on first launch.
- [ ] Manual choice, system mode, restart, and account switching behave consistently.
- [ ] All product, accessibility, notification, menu, recovery-page, and manifest copy is covered.
- [ ] `<html/root lang>` and `dir` are correct.
- [ ] UI locale does not affect learning, explanation, content, or speech language.
- [ ] Every user-facing date, number, list, duration, and file size uses the formatter facade.
- [ ] Backend product errors have stable codes, and clients never show unknown raw details.
- [ ] AUI and Current Activity do not treat text in one language as domain identity.
- [ ] Translated strings are never persisted in business state or analytics.
- [ ] `lint:i18n` prevents new bare copy, missing keys, and placeholder drift.
- [ ] Core pseudo-locale visual checks pass.
- [ ] Critical multilingual E2E journeys pass for the source locale plus representative CJK and RTL locales.
- [ ] Mobile native metadata, permissions, and notifications pass device testing.
- [ ] Desktop menu, tray, updater, recovery, and Inspector pass.
- [ ] Extension `_locales`, Options, content overlay, and release gate pass.
- [ ] Locale terminology and tone receive human review before a public release.
- [ ] Traditional Chinese and Arabic RTL behavior pass their platform-specific release gates.

## 18. Rough Effort Estimate

Only a range is possible before completing the precise inventory and glossary:

| Work package                                                                | Estimate                                                       |
| --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| i18n core, formatters, guards, and test helpers                             | 3-5 engineering days                                           |
| Locale preference, account sync, error protocol, and language-model cleanup | 5-8 engineering days                                           |
| Full Web extraction and tests                                               | 8-12 engineering days                                          |
| Full Mobile extraction, native configuration, and device testing            | 7-10 engineering days                                          |
| Desktop main/renderer/native surfaces                                       | 3-5 engineering days                                           |
| Browser Extension                                                           | 5-8 engineering days                                           |
| Production-locale authoring, terminology review, pseudo/visual/E2E closure  | 8-12 engineering days                                          |
| **Total**                                                                   | **Approximately 39-60 engineering days, plus language review** |

This estimate was recorded before implementation and is retained only as planning history. The final scope includes `zh-TW`, genuine Arabic RTL behavior, and 12 additional non-source catalogs; actual verification status is represented by the gates in the maintained playbook rather than this estimate.

## 19. Principal Risks and Controls

| Risk                                             | Control                                                                                  |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| UI locale is reused for AI/TTS/learning content  | Independent fields and contract tests                                                    |
| Chinese silently falls back to English           | CI-enforced complete semantic-key parity for production locales                          |
| `Error.message` leaks backend/provider details   | Stable error codes, allowlisted params, and UI mappers                                   |
| Memoized/cache content remains in the old locale | Do not persist translated strings; locale-aware keys and switch coordinator              |
| Mobile first screen flashes English              | Include i18n in the splash initialization gate                                           |
| Scheduled notifications retain the old language  | Cancel and reschedule after locale changes                                               |
| Desktop native menus remain English              | Main-process translator and menu/tray rebuild                                            |
| Extension overlay inherits page direction/font   | Explicit `lang`, `dir`, and font on the shadow root                                      |
| E2E broadly fails after copy migration           | Pin default tests to `en-US`, preserve English copy, and add representative locale cases |
| AST false positives cause broad exclusions       | Precise node classification and a reason for each allowlist entry                        |
| CJK font, uppercase, or truncation defects       | Separate UI/learning fonts and run `en-XA`/`zh-CN` visual passes                         |
| Locale-varying responses leak across cache keys  | Prefer locale-neutral APIs; otherwise use `Vary` and locale-aware keys                   |

## 20. Shortcuts to Avoid

- Add a language dropdown only to `SettingsPage`.
- Rename `learningLanguage` and reuse it as UI locale.
- Use English source text as translation keys.
- Call `navigator.language` or `toLocaleDateString()` independently on every page.
- Ask the Backend to translate every error according to a header.
- Call a global React hook from shared hooks.
- Fetch catalogs from a CDN at runtime.
- Invoke an LLM in the client to translate copy on demand.
- Allow any production locale's missing keys to fall back silently to English indefinitely.
- Claim RTL readiness from metadata alone without logical-layout, gesture, and native-direction verification.
- Finish the main repository while ignoring Desktop main or the Chrome Extension.

## 21. Confirmed Product Decisions

1. **Production locales:** `en-US`, `zh-CN`, `zh-TW`, `ja-JP`, `ko-KR`, `es-419`, `pt-BR`, `fr-FR`, `de-DE`, `ru-RU`, `ar-SA`, `hi-IN`, `id-ID`, `vi-VN`, and `th-TH`.
2. **Traditional Chinese:** map `zh-Hant`, `zh-TW`, `zh-HK`, and `zh-MO` to the independent `zh-TW` catalog, never to Simplified Chinese.
3. **RTL:** `ar-SA` is supported end to end; direction metadata, logical layout, directional controls, gestures, and Mobile native restart behavior are part of the release contract.
4. **Teaching support language:** keep it independent from UI locale. Resolve and persist it from system language for a new user, then allow independent changes.
5. **Progressive explanations:** retain four stages for Sentence Study/Review and three for Reading. Language-neutral support stages use the explicit `explanationLocale`; earlier learning stages remain in the learning language.
6. **Extension:** include it in the same i18n completion standard while implementing and releasing it from its independent repository.
7. **Translation delivery:** all catalogs are reviewed source files bundled with the applications; no external translation API or runtime machine translation participates in product behavior.

## 22. Primary References

- i18next TypeScript: <https://www.i18next.com/overview/typescript>
- i18next Namespaces: <https://www.i18next.com/principles/namespaces>
- i18next Fallback: <https://www.i18next.com/principles/fallback>
- i18next Plurals: <https://www.i18next.com/translation-function/plurals>
- i18next Formatting: <https://www.i18next.com/translation-function/formatting>
- react-i18next hooks: <https://react.i18next.com/latest/using-with-hooks>
- Expo Localization SDK: <https://docs.expo.dev/versions/latest/sdk/localization/>
- Expo Localization guide: <https://docs.expo.dev/guides/localization/>
- Electron `app.getPreferredSystemLanguages()`: <https://www.electronjs.org/docs/latest/api/app#appgetpreferredsystemlanguages>
- Chrome Extension i18n API: <https://developer.chrome.com/docs/extensions/reference/api/i18n>
- Chrome locale message format: <https://developer.chrome.com/docs/extensions/how-to/ui/localization-message-formats>
- BCP 47 / RFC 5646: <https://www.rfc-editor.org/rfc/rfc5646>
- HTTP `Accept-Language` / `Vary` / RFC 9110: <https://www.rfc-editor.org/rfc/rfc9110.html#name-accept-language>
- ECMA-402 Internationalization API: <https://tc39.es/ecma402/>
- HTML `lang`: <https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/lang>
- HTML `dir`: <https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/dir>
- FormatJS React Intl (alternative considered): <https://formatjs.github.io/docs/react-intl/>
- Lingui React/CLI (alternative considered): <https://lingui.dev/ref/react>
