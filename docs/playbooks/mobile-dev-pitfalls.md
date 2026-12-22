# Mobile Development Pitfalls

> Use this playbook for mobile styling, native/runtime mismatches, list rendering,
> and gesture regressions. Dependency versions come from the current package
> manifests and `pnpm-workspace.yaml`; theme rules come from
> [Design Tokens Single Source](design-tokens-best-practices.md#mobile-contract).
> The explicitly marked SDK 54 incident below is historical. Current architecture,
> data ownership and test environments follow [Mobile Architecture](mobile-architecture.md),
> [Local data](local-data.md) and [Frontend And Mobile Testing](frontend-mobile-testing.md).

---

## 1. React Version Conflicts

### Symptom

"Invalid hook call" runtime error when running mobile app.

### Root Cause

Different workspace consumers can resolve multiple React runtimes, or resolve
versions incompatible with the installed Expo/React Native binary.

### Fix

Inspect resolution before changing dependencies:

```bash
pnpm --filter @noquitlingo/mobile why react
pnpm --filter @noquitlingo/mobile why react-dom
pnpm --filter @noquitlingo/mobile exec expo install --check
```

Align the Mobile manifest, shared-package peer/dev dependencies and the existing
`pnpm-workspace.yaml` overrides with the current Expo SDK. Keep React and React DOM
aligned. Native dependency changes also require a matching native build; Metro
cache clearing cannot repair a JS/native version mismatch.

---

## 2. NativeWind CSS Not Applied (White Screen)

### Symptom

App renders with no styles - white background, unstyled text.

### Root Cause

Missing generated tokens, incomplete content globs, or broken Babel/Metro
integration can leave NativeWind classes without usable native styles.

### Fix

Check the existing integration points rather than introducing another palette:

- `apps/mobile/global.css` imports generated token CSS before NativeWind directives:

  ```css
  @import "@noquitlingo/ui-tokens/generated/css/variables.css";
  ```

- `tailwind.config.js` scans both `app/` and `src/`, and composes `nativewind/preset`
  with `@noquitlingo/ui-tokens/generated/nativewind/preset`.
- Preserve the current Babel and Metro wrappers, including `withNativeWind`'s
  `global.css` input. Their other native, cache and Storybook configuration still
  applies; a minimal replacement config can remove required behavior.
- Token source changes belong in `packages/ui-tokens/tokens/`; rebuild generated
  output with `pnpm tokens:build`. Product UI selects theme maps through
  `apps/mobile/src/theme/` and keeps explicit themed RN styles for critical roots.

Follow the [Mobile token contract](design-tokens-best-practices.md#mobile-contract)
for generation, consumption and style checks.

---

## 3. Historical SDK 54 SafeAreaView edges Crash

### Symptom

App loads, shows splash, then immediately crashes on Android emulator.

### Log Error

```
Native crash in libreact_codegen_safeareacontext.so
at RNCSafeAreaViewShadowNode::adjustLayoutWithState()
```

### Root Cause

This failure was observed with React Native 0.81.5 / Expo SDK 54 and an explicit
`edges` prop. That incident does not establish a restriction for the current SDK.

### Fix

For a current crash, capture the native stack, verify the installed binary and
`react-native-safe-area-context` version, and reproduce the affected layout. The
historical workaround removed explicit `edges` on the affected screen. Apply it
only when the same failure is established; preserve intentional inset ownership
on current screens.

---

## 4. Android Remote Push Notifications in Expo Go

### Symptom

App crashes on startup with:

```
expo-notifications: Android Push notifications functionality provided by expo-notifications was removed from Expo Go with the release of SDK 53. Use a development build instead of Expo Go.
```

### Root Cause

Android remote push notification support was removed from Expo Go in SDK 53.
The `expo-notifications` package remains part of this app's native build; this
message does not mean all notification functionality was removed.

### Fix

Use the installed development client for this app's native integrations:

```bash
pnpm --filter @noquitlingo/mobile dev
```

When a new native binary is needed, use the platform build script (`android` or
`ios`). Preserve the app's `NotificationService` initialization and settings
behavior; removing them to accommodate Expo Go changes the product.

---

## 5. Missing react-native-safe-area-context

### Symptom

SafeAreaView renders but app crashes when navigating to screens using it.

### Root Cause

The package was only installed as a transitive dependency, not explicitly in `package.json`.

### Fix

Keep `react-native-safe-area-context` as a direct Mobile dependency compatible
with the current Expo SDK. When repairing that dependency, use Expo's version
selection from the Mobile package:

```bash
pnpm --filter @noquitlingo/mobile exec expo install react-native-safe-area-context
```

A native dependency change requires a matching platform build and installed
client. Follow the applicable native build playbook before regenerating projects;
`prebuild --clean` is not a routine prerequisite for JS changes or native unit tests.

---

## 6. pnpm Temporary Directory Issues (Windows)

### Symptom

`pnpm install` fails with:

```
ENOENT: no such file or directory, scandir 'node_modules/react-native-css-interop_tmp_***/node_modules'
```

### Root Cause

NativeWind's postinstall script creates temp directories that conflict with Windows file locking.

### Fix

```powershell
# Clear problematic temp directories
rm -rf node_modules/react-native-css-interop_tmp_*

# Retry install (packages still install despite errors)
pnpm install
```

---

## 7. Metro Bundler Cache Issues

### Symptom

Changes to `tailwind.config.js` or `global.css` not reflected in app.

### Fix

Restart Metro after bundler configuration changes. If extraction still serves
stale styles, start the development client with a cleared Metro cache:

```bash
pnpm --filter @noquitlingo/mobile dev --clear
```

Cache clearing does not update native code or repair a mismatched installed binary.

---

## 8. Android Emulator Instability

### Symptom

App crashes, freezes, or shows black screen on Android emulator.

### Context

The original incident involved an older x86 emulator/native stack. A black
screen alone does not establish emulator instability; inspect native and JS logs
and verify the installed build before changing app code.

### Workaround

Reproduce on the intended emulator/device. Use a physical device for native
painting, gesture continuity and background-playback qualification. Start the
installed development client with the Mobile `dev` script; device selection and
ADB/CDP procedures live in [Mobile CDP And ADB Debugging](mobile-cdp-adb-debugging.md).

---

## 9. Development Build vs Expo Go

| Boundary                                                      | Required environment                                 |
| ------------------------------------------------------------- | ---------------------------------------------------- |
| This app's native storage, dictionaries and Media3 modules    | A native build containing those modules              |
| Android remote push notifications                             | A development/production build rather than Expo Go   |
| Background playback, lock-screen controls and native painting | The affected native platform and build configuration |

### Recommendation

The Mobile `dev`/`start` scripts target a **development client**. Build a matching
client when native dependencies or configuration change:

```bash
pnpm --filter @noquitlingo/mobile android
# On an iOS build host:
pnpm --filter @noquitlingo/mobile ios
```

The optional `dev:go` script is for compatible prototypes; it cannot qualify this
app's custom native integrations. Keep build profiles in `apps/mobile/eas.json`
and native-module procedures in their existing owners.

---

## Quick Commands Reference

```bash
# From the repository root: start the installed development client
pnpm --filter @noquitlingo/mobile dev

# Clear stale Metro transforms when required
pnpm --filter @noquitlingo/mobile dev --clear

# Build a matching Android client after native changes
pnpm --filter @noquitlingo/mobile android

# Inspect dependency compatibility
pnpm --filter @noquitlingo/mobile exec expo install --check
```

---

## Related Files

- `apps/mobile/package.json` - Dependencies
- `apps/mobile/global.css` - Generated token CSS entry
- `apps/mobile/tailwind.config.js` - Tailwind config
- `apps/mobile/metro.config.cjs` - Metro bundler config
- `apps/mobile/app/_layout.tsx` - App entry point
- `apps/mobile/src/lib/platform-init.ts` - Platform adapters

---

## 10. NativeWind Alpha Slash Syntax Not Applied

### Symptom

The modal background is transparent, showing a white screen instead of a translucent scrim:

```jsx
// Not applied — transparent background
<View className="bg-black/50">
  <Text>Content</Text>
</View>
```

### Root Cause

Alpha utilities and token combinations have produced unreliable paint on
critical native surfaces. Generated preset support for opacity does not replace
verification of the actual NativeWind/RN boundary.

### Fix

Build theme-dependent styles once per theme, then select them through the Mobile
scope. This preserves theme changes and explicit RN paint:

```tsx
import { View } from "react-native";
import { rgbaToken } from "../styles/tokens";
import { createThemedStyles, useThemedStyles } from "../theme";

const stylesByTheme = createThemedStyles(({ colors }) => ({
  scrim: {
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.5),
  },
}));

function Scrim() {
  const styles = useThemedStyles(stylesByTheme);
  return <View style={styles.scrim} />;
}
```

Use the same pattern for critical borders and backgrounds. Retired static
`colorTokens`/`surfaceStyles` aliases and hardcoded production palettes are not
valid replacements; see the [Mobile token contract](design-tokens-best-practices.md#mobile-contract).

---

## 11. Conditional ClassName Style Warnings

### Symptom

NativeWind logs warnings about conditional styles:

```
NativeWind: Conditional classes are not currently supported
```

### Root Cause

Dynamically switching className with ternary expressions can produce unstable styles or warnings:

```jsx
// Problematic code
<Text className={`text-sm ${isCompleted ? "text-accent-primary" : "text-text-muted"}`}>
```

### Fix

Keep static layout classes and resolve state-dependent colors from the current
theme. Inside the component:

```tsx
const { colors } = useMobileTheme();

<Text
  className="text-sm"
  style={{ color: isCompleted ? colors.text.primary : colors.text.muted }}
>
  {label}
</Text>;
```

Complete literal class strings can still be used where supported; constructing
partial class names prevents reliable extraction. For function-valued pressed
styles, use `StyledPressable` from `src/components/ui/StyledPressable.tsx`, which
resolves callbacks before NativeWind interop. See the architecture's
[style guardrails](mobile-architecture.md#mobile-style-guardrails).

---

## 12. Dynamic Class Names in Template Strings

### Symptom

Colors are missing or appear transparent:

```jsx
// Problem
<View className={`bg-accent-${isDanger ? "danger" : "primary"}/20`} />
```

### Root Cause

NativeWind cannot parse dynamically concatenated class names, especially when combined with alpha syntax.

### Fix

Resolve the conditional value from the current theme. Inside the component:

```tsx
const { colors } = useMobileTheme();

<View
  className="w-2 h-full rounded-full"
  style={{
    backgroundColor: isSelected ? colors.action.primaryBg : colors.surface.card,
  }}
/>;
```

For color alpha, use `rgbaToken` with a generated RGB role. Whole-view `opacity`
also fades children. Generated presets own CSS variable/opacity formatting;
RN style values must be concrete native values. Keep editable color definitions
in canonical token sources rather than adding app-local Tailwind scales.

---

## 13. Transparent Modal Background

### Symptom

Opening the book selector shows a transparent modal background with no visible scrim.

### Root Cause

NativeWind's `bg-black/50` syntax is not applied, leaving the background fully transparent.

### Fix

For ordinary sheets, reuse `src/components/ui/NativeBottomSheet.tsx`; it owns a
themed RN scrim, surface and border independently of NativeWind alpha classes:

```tsx
<NativeBottomSheet visible={visible} onDismiss={onDismiss}>
  {children}
</NativeBottomSheet>
```

Custom modal flows retain their own gesture/keyboard requirements. Reading lookup
sheet motion and backdrop lifetimes follow
[Native Reading Chrome and Lookup Sheet](mobile-architecture.md#native-reading-chrome-and-lookup-sheet).
Input-heavy audiobook sheets follow the architecture's audiobook contract. Keep
critical styles themed and explicit rather than copying a dark-only modal palette.

---

## 14. Web-Only Styles Not Applied

### Symptom

Some styles do not work on Native:

```jsx
// Web only — these do not work on Native
<View className="bg-inherit" />
<View className="bg-current" />
```

### Root Cause

`bg-inherit` and `bg-current` are Web-only properties unsupported by NativeWind.

### Fix

Resolve a concrete themed native surface inside the component:

```tsx
const { surfaces } = useMobileTheme();

<View style={surfaces.page} />;
```

CSS `currentColor` and `var(...)` strings are not concrete RN background colors.

---

## 15. backgroundOpacity Plugin Disabled by Default

### Symptom

The `bg-opacity-XX` classes cannot be used to set opacity dynamically.

### Root Cause

A background-opacity utility may be absent from extraction or fail at the
native interop boundary. Changing a Tailwind plugin alone does not establish
correct native paint.

### Fix

Use `rgbaToken` with the current theme's generated color role for a translucent
background, as in section 10. Use native `opacity` only when the entire subtree
should fade. Keep the existing generated NativeWind preset and verify the
critical surface on the affected device.

---

## 16. Low-Opacity Backgrounds Appear Fully Transparent on Mobile (Glassmorphism Fails)

### Symptom

Components with a glassmorphism (frosted-glass) effect on Web, such as `bg-bg-elevated` corresponding to `rgba(255,255,255,0.05)`, appear fully transparent on mobile, making text hard to read.

### Root Cause

React Native does not natively support CSS `backdrop-filter: blur(...)`. Without blur, low-opacity backgrounds (< 10%) are nearly invisible over complex mobile backgrounds.

---

## 17. False Success: Card Styles Changed but Look the Same

### Symptom

During mobile parity adjustments, the code diff changes clearly but the physical-device/emulator appearance barely changes, especially card shells in Library/Discover/Review/Stats/Settings.

### Root Cause

Three factors combine:

1. **NativeWind is unreliable for some Tailwind syntax**
   - Alpha slash classes (`bg-*/95`, `bg-*/90`, `bg-*/50`) can be ignored or degraded in some scenarios.
   - Dynamic template class names and complex conditional class names are not extracted reliably on RN, so code may compile without taking effect at runtime.
2. **Critical visual styles live in className**
   - If core card properties—background alpha, detailed corner radii, and shell borders—depend on those unstable classes, the result falls back to the old appearance.
3. **Metro caching amplifies the misdiagnosis**
   - Style-extraction caches can show old styles, making the adjustment appear ineffective.

### Fix

1. Build **critical card-shell styles** with module-level `createThemedStyles`:
   - Generate translucent backgrounds with the selected theme's RGB roles and `rgbaToken`.
   - Set `borderRadius`, `borderWidth`, and `borderColor` explicitly.
   - Reuse the theme's generated shadows/elevation where required.
2. Select styles with `useThemedStyles`; retain utility classes for stable layout.
3. Restart Metro after configuration changes; clear transforms only when stale
   extraction remains, as described in section 7.

### Stability Rule (Recommended)

- **Card-shell first rule**: For components most sensitive to visual differences—main page cards, list cards, and section shells—prefer `StyleSheet` to make the appearance reliable.
- **Utility-class second**: Use className for structure/typography, not high-risk visual semantics such as alpha, complex conditional concatenation, or arbitrary values.

### Themed Surface Example

```tsx
const stylesByTheme = createThemedStyles(({ colors }) => ({
  card: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderRadius: 16,
    borderWidth: 1,
  },
}));

function Card() {
  const styles = useThemedStyles(stylesByTheme);
  return <View style={styles.card} />;
}
```

Import the helpers through `src/theme/`, as in section 10. Choose blur only when
required by the product and supported by its native dependencies; keep the
surface readable in both themes.

---

## 18. NativeWind Border Colors Fall Back to Black

### Symptom

On physical devices or emulators, cards, dividers, and button borders on Podcast/Review/Settings pages appear black. Web or screenshot diffs may suggest the colors changed, while the RN runtime still renders black borders.

```tsx
// Risky: RN may not reliably resolve the border color
<View className="rounded-2xl border border-white/10 bg-zinc-950/80" />
<View className="border-b border-border-subtle/60" />
```

### Root Cause

NativeWind does not reliably resolve `border-*` tokens, `border-*/xx` alpha slash syntax, and some class combinations at React Native runtime. Layout classes take effect, but `borderColor` never reaches the RN style, so React Native uses the platform default, usually appearing as a black border.

### Fix

Build explicit themed RN borders. Directional borders need the matching color
property as well as their width:

```tsx
const stylesByTheme = createThemedStyles(({ colors }) => ({
  card: { borderWidth: 1, borderColor: colors.border.default },
  divider: { borderBottomWidth: 1, borderBottomColor: colors.border.default },
}));

function Card() {
  const styles = useThemedStyles(stylesByTheme);
  return (
    <View style={styles.card}>
      <View style={styles.divider} />
    </View>
  );
}
```

Use theme-selected fallback maps from `useMobileTheme()` when an existing helper
fits the surface. Low-level generated maps live in `src/styles/`; the retired
static `nativeWindFallbacks` export must not return.

### Regression Tests

Run `pnpm --filter @noquitlingo/mobile lint:styles` and the relevant existing
style guardrails. Component behavior belongs in the formal Jest/RNTL lane;
source audits alone do not prove native border paint. Verify affected themes
on the native platform when making visual claims.

Existing reference tests:

- `apps/mobile/src/styles/nativeWindBorderFallback.test.ts`

---

## 19. Home Background Appears Transparent or Split into Layers

### Symptom

When scrolling Mobile Home vertically, the background can appear split through the middle, with a whitish top and grayish bottom. Users may think the page remains transparent or that its base color covers only part of the screen.

### Root Cause

This usually comes from multiple overlapping background layers, not just a transparent `SafeAreaView`:

1. The page root or `ScrollView` relies only on `className="bg-bg-base"`, without an RN `style` fallback.
2. The scrolling content layer is transparent, revealing an absolutely positioned background behind it.
3. A background component uses fixed-height decorative wash bands, such as `bg.elevated` at the top and `bg.surface` in the middle, exposing fixed color-block boundaries during scrolling.

### Fix

Home and other full-screen pages need a consistent opaque foundation:

```tsx
const { surfaces } = useMobileTheme();

<SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
  <ScrollView className="flex-1" style={surfaces.pageBackground}>
    {/* content */}
  </ScrollView>
</SafeAreaView>;
```

Do not place fixed-height vertical color bands behind scrolling content. For visual hierarchy, let cards/sections own their `backgroundColor`, borders, and shadows instead of simulating a gradient with page-level absolutely positioned bands.

### Regression Tests

Existing reference tests:

- `apps/mobile/src/styles/mobilePageBackground.test.ts` guards explicit page
  backgrounds and rejects foundation alpha classes such as `bg-bg-base/xx`,
  `bg-bg-surface/xx`, and `bg-bg-elevated/xx`.

For Home changes, also verify native scrolling against `NavScreen.tsx` and its
shared backdrop; source guardrails alone cannot establish the painted result.

---

## 20. Mobile Reading Highlights, Blank Areas, and Performance Regressions

### Symptom

Mobile Reading previously experienced these issues in succession:

1. Looked-up study words/phrases did not match Web styling: Web used pale yellow with an orange `border-bottom`, while Mobile often showed pale yellow with a black underline.
2. Black collocation underlines were invisible in some approaches.
3. During rapid up/down scrolling, paragraphs briefly went blank and loaded only after a delay.
4. Some native-text approaches caused frequent paragraph-start flicker, body content disappearing after loading, or only the title and opening image remaining.

### Failed Attempts

These approaches have already been evaluated; do not repeat them:

1. **RN inline `Text` + `textDecorationColor`**: Android does not reliably honor `textDecorationColor`. Underlines follow the text color, turning study highlights into black lines.
2. **Two nested `Text` layers**: setting an orange underline on the outer layer and restoring black body text on the inner layer still produces a black underline on Android. Underline paint is tied to inner text paint and cannot be separated this way.
3. **Pale yellow background only**: stable, but visually inconsistent with Web and insufficient to distinguish study highlights from collocations.
4. **`includeFontPadding=false`**: barely improves RN `Text` `borderBottom` placement because the main causes are token `lineHeight` and phrase vertical padding.
5. **Android Expo native view (`TextView + SpannableString + LineBackgroundSpan`)**: background/border drawing is possible in theory, but integrating it into the main Reading path caused unstable prop ordering, measurement, and recycling, leading to paragraph flicker, disappearing body content, and missing highlights. Keep this experimental module out of the main commit.
6. **Full rich/token rendering for every sentence**: turns every paragraph cell into a heavy token tree. Even plain-styled token skeletons increase virtualized-list pressure during rapid scrolling, causing longer blank areas and delayed loading.
7. **Returning to token-level `Pressable` everywhere**: earlier profiling identified this as a main cause of 1–3 second slow commits; do not restore it as the default.
8. **Merging short study phrases into one `Text` token**: tapping a collocation such as `tyranny of` turns it into a single RN `Text` that cannot wrap naturally, changing width and line breaks or even clipping the second word.
9. **Increasing `FlatList` batch parameters to preload more**: physical-device observation showed stalls when loading new content farther down, but smooth scrolling within the same range after loading. The bottleneck is the mount/measurement/token-tree render peak for new paragraph cells, not ordinary `onScroll`. `initialNumToRender=6` / `maxToRenderPerBatch=3` still stuttered at loading boundaries; `1/1/100ms` spread the work more smoothly.

### Root Cause

Web's `background + border-bottom` relies on DOM/CSS inline-box capabilities; React Native Android inline `Text` is not equivalent:

- `textDecorationColor` is unreliable, so underline color cannot reliably be separated from text color.
- `borderBottom*` does not behave naturally on nested inline `Text` as it does on Web.
- Replacing body text with native views crosses virtualized-list recycling/measurement boundaries, adding more risk than styling benefit.
- Tokenizing every sentence increases React-tree and layout costs, causing blank areas during rapid scrolling. Plain-styled token skeletons are not a suitable default off-window path either.
- `VirtualizedList: large list that is slow to update` together with stalls while loading farther down usually means new-cell mounting/rendering is too expensive. If that range scrolls smoothly after loading, prioritize batch mounting and lightweight placeholders over `onScroll` optimization.

### Final Working Approach

The current working approach spans `apps/mobile/app/reading/[id].tsx`, `NativeReadingRenderer.tsx`, `NativeParagraphBlock.tsx`, and `NativeSentence.tsx`:

1. **Use a conservative `FlatList` for body Reading**: paragraph cells have dynamic heights, and the body path disables clipped subviews. Stale recycling/clipping measurements can make the next paragraph overlap the previous one or create large gaps that later recover. Page/image reading can retain LegendList recycling separately.
2. **Base positioning on real cell layout**: `NativeReadingRenderer` records actual cell `y/height` through `CellRendererComponent` and must forward `onLayout` to `VirtualizedList`. Estimated-offset fallback must not be the primary strategy for collocation loading or restore positioning.
3. **Minimize mount batches**: physical-device verification supports keeping `initialNumToRender={1}`, `maxToRenderPerBatch={1}`, `updateCellsBatchingPeriod={100}`, and `windowSize={5}` on the current body path. This spreads loading work but may rely more on lightweight placeholders and later hydration during very fast flings. Do not increase batch sizes by intuition.
4. **New noncritical paragraphs may be lightweight during scrolling**: while actively scrolling, paragraphs not yet viewable and outside the restore/critical range may first render plain `Text`, without collocation-snapshot subscriptions or token spans. After scrolling stops, hydrate them into complete semantic token trees through `scrollRenderEpoch`. This only flattens loading-boundary peaks; it does not restore a persistent rich/plain tap gate.
5. **Interactive paragraphs in ordinary Reading use semantic token trees**: stable/interactive mounted paragraphs render word/space/punctuation token spans, with lookup `onPress` on word tokens. Article Review's `highlighted` lookup scope is a narrow exception: sentences without visible review targets/collocations reuse the plain inline renderer; only sentences with actual lookup highlights get token trees.
6. **Remove scroll-owned rich/plain/visualRich/interactive tap gates**: `richSentenceWindow`, `interactiveSentenceIndex`, scroll idle, and collocation notifications cannot decide whether ordinary Reading tokens are tappable. At most they influence preloading or visual-refresh policy. Article Review's highlighted-only rule is a product scope, not a scrolling window.
7. **Ordinary Reading collocations change decoration only**: arrival changes underline/background/lookup targets, not token count, token keys, font/lineHeight/padding/margin, or wrapper structure. Article Review may hydrate a previously unhighlighted sentence once from plain inline to stable token rendering, but highlighted phrases must still retain word/space/word boundaries.
8. **Conditionally read the latest collocation store on tap**: only when the rendered target remains a base `word` / `vocab` should token press use the sentence word index to find a covering collocation in the current store. This covers data arriving before its decoration notification commits. If a study word, study phrase, wordbook phrase, or collocation is already explicitly rendered, the on-screen lookup target takes precedence and must not be replaced by another overlapping collocation.
9. **Decouple collocation loading from sentence visibility**: after article/focus/bootstrap readiness, load deterministically from item range + lookahead + restore critical range, without sentence-level visibility tracking. Word lookup must also be available immediately when body text arrives first.
10. **Prioritize nearby foreground work; prefetch distant content**: use foreground loading for current-screen/near-window collocations and only `prefetchCollocations` for distant lookahead, so far-away pending queues do not delay upcoming sentences.
11. **Notification policy affects visual refresh only**: notify and refresh locally as soon as practical for the restore critical range, current screen, and the area ahead in the scrolling direction. Distant prefetch results must not trigger broad rerenders. `FlatList extraData` must not carry a global collocation version; paragraph-local subscriptions handle collocation updates.
12. **RN fallback rich sentences use `View flexWrap + Text token`**: each token `Text` owns a real `borderBottomColor` instead of using inline `textDecorationLine` for study underlines.
13. **Study word / study phrase**: use the current theme's `colors.learning.wordHighlightBgRgb` / `phraseHighlightBgRgb` with `rgbaToken`, and `wordHighlightBorder` / `phraseHighlightBorder` for the real bottom border. `NativeSentence.tsx` owns the concrete styles.
14. **Collocation**: use the themed `colors.learning.collocationUnderline` as the real `borderBottomColor`, not `textDecorationColor`.
15. **Line placement**: keep token `lineHeight` below body-sentence line height so the border stays close to the text, then restore interline spacing with `marginBottom`. The current working value is token `lineHeight: 22`, with `sentenceTextStyle.lineHeight - tokenLineHeight` making up the difference.
16. **No `paddingVertical` on study phrases**: vertical padding pushes the border away and creates a noticeable mismatch with Web.
17. **Preserve study-phrase word boundaries**: tapping a collocation changes styling only. Keep word / space / word segmentation rather than merging the phrase into one token, avoiding width jumps and RN line-wrap clipping.
18. **Keep native text views out of the main path**: do not reintroduce `LumoraReadingText` / `LumoraReadingTextView` without repeating full measurement/recycling verification.

### Guardrails

- Do not use `textDecorationLine` for orange study-highlight underlines; Android falls back to black.
- Do not merge short study phrases into one RN `Text`. Token structure must stay stable before and after tapping; only styling changes.
- Do not restore a gate that waits for global scroll idle before loading collocations. Requests may continue during scrolling and visual notifications may be locally delayed, but tap lookup must not be delayed.
- Do not overwrite explicit rendered study/collocation targets from the latest store. For overlapping phrases, the popup entry must match the highlight the user actually saw and tapped.
- Do not let distant prefetch results trigger full-list refreshes through `FlatList extraData`; keep collocation notifications as local as possible.
- Do not make lightweight rows mounted during scrolling a persistent state. Hydrate after scrolling stops, and do not permanently remove token lookup from ordinary Reading's critical/current rows for performance. Article Review's sentence-level plain path without visible lookup highlights is not this scrolling gate.
- Do not restore mounted-row tap gates based on scrolling, visible windows, or hydration. If ordinary Reading semantic token trees remain slow, retain the `1/1/100ms` batch settings first, reduce sentences per paragraph chunk, or investigate native attributed text. Article Review may select its sentence-level plain renderer only from `interactiveLookupScope="highlighted"` and actual visible lookup highlights.
- Do not judge Reading performance only from emulators or screenshots. Manually exercise rapid up/down scrolling, reading restoration, collocation-level changes, and tap lookup.
- Before adding native text rendering, prove stability under virtualized-list recycling, dynamic-height measurement, batched prop updates, rapid scrolling, and restore positioning.
- Treat memoized-renderer reference stability as a performance contract. When underlying data has not changed, arrays, Sets, objects, and callbacks passed to paragraphs/sentences must not acquire new references merely because the parent rerenders.
- When caching filtered results by source-array identity, require immutable/replaced-on-write source arrays. If callers mutate in place, invalidate with an explicit version or content key instead.
- Do not repeatedly construct `RegExp`, `Intl` formatters, parsers, or other immutable helpers inside sentence/token/collocation hot loops. Hoist them to module scope or cache by configuration, and constrain construction counts with structural tests.
- `onContentSizeChange`, layout, and `onScroll` can arrive out of order. For monotonically growing pinned content, scroll events carrying stale `contentSize` must not overwrite newer measured heights.
- Lazy/pinned renderers must bound appends per gesture and per scheduler turn. A near-bottom check must not recursively mount many rich chunks using stale geometry.
- Performance regressions should assert stable references, construction counts, notification scope, batch limits, and out-of-order event behavior. Do not substitute jitter-prone millisecond thresholds for physical-device acceptance.
- See [Mobile React Profiler Playbook](mobile-react-profiler.md#interaction-stall-sop) for the general investigation sequence and evidence interpretation.

### Useful Files

- `apps/mobile/src/features/reading/native/NativeSentence.tsx`
- `apps/mobile/src/features/reading/native/NativeParagraphBlock.tsx`
- `apps/mobile/src/features/reading/native/NativeReadingRenderer.tsx`
- `apps/mobile/src/features/reading/native/NativePinnedReadingRenderer.tsx`
- `apps/mobile/src/features/reading/native/renderSentenceTokens.tsx`
- `packages/shared/src/utils/collocationHighlight.ts`

---

## 21. Mobile Transcript / Large List JS Thread Blocking

### Symptom

When long Mobile transcript, subtitle, or review-sentence lists exhibit these symptoms, do not diagnose solely from network request counts:

- `VirtualizedList: You have a large list that is slow to update` appears after rapid scrolling.
- New areas appear to wait for loading, with stalls or brief blank areas at scrolling boundaries.
- After scrolling stops, tapping a row executes audio/business actions immediately, but selection styling, current-row highlights, or nearby decoration appear late.
- Playback auto-follow pulls the list back to an old position while the user scrolls or waits for loading.

### Root Cause

These issues usually involve synchronous render peaks on the JS thread, not just slow requests:

- Building token trees, `Pressable` elements, and store subscriptions for every visible row makes new-cell mounting expensive.
- Broad rerenders from global versions, `extraData`, or unstable render callbacks amplify stalls when collocation/highlight decoration results arrive.
- If a row tap performs selection styling, seek-state updates, bridge calls, analytics, decoration preloading, and rich-token switching in one frame, visual feedback queues behind that work.
- Falling back to the highest measured row or 0 in `scrollToIndexFailed` while the user scrolls looks like a sudden automatic jump back.
- `requestAnimationFrame` / `setTimeout` only stagger work; they cannot replace reducing synchronous work, and they are delayed too when the JS thread is busy.

### Working Approach

Split long-list interactions by priority: respond with visible feedback first, then perform audio/network/decoration work.

1. **Keep rows lightweight while scrolling**: noncritical rows render only plain `Text` and necessary low-cost highlights, without collocation-snapshot subscriptions, token spans, or token-level `Pressable` elements.
2. **Bound the rich window explicitly**: only the playing row, selected row, or a small radius of neighbors renders collocation/semantic token trees. Verify rapid scrolling on a physical device before increasing the radius.
3. **Separate display and tap ranges**: collocation previews may appear within `+/-N` of the current row, but lookup interaction should remain on rows that actually need it, avoiding large pressable-token trees in every preview row.
4. **Keep render callbacks stable**: do not capture frequently changing active indices, playback seconds, or collocation versions in `renderItem` or row `renderText` callbacks. Reduce them to row-level boolean props and memoize so only rows whose state changes rerender.
5. **Subscribe locally, not through global refreshes**: collocation-store updates should notify relevant sentences/rows. Do not refresh whole batches of mounted rows through list-level `extraData`, global cache versions, or large parent-object changes.
6. **Coalesce visible-window loading during scrolling**: `onViewableItemsChanged` records only the latest window. Do not trigger a foreground batch for every screen during active scrolling; load the final window after scrolling/idle. The playing row and a small neighborhood may load immediately through a separate path.
7. **Prioritize tap feedback**: row press first cancels pending auto-scroll/collocation flushes and commits selection styling. Defer seek, analytics, preloading, and rich hydration to the next frame or lower-priority work. Do not switch heavy token trees in the press handler's same synchronous segment.
8. **Auto-follow respects user scrolling**: clear pending `scrollToIndex` retries and extend the suppression window when users drag, fling, wait for loading, or have just tapped a row. `onScrollToIndexFailed` must not fall back to stale measured positions or 0 during user scrolling.
9. **Batch APIs do not guarantee smoothness**: backend batching reduces request counts, but concurrent batch responses can still trigger many row renders. Control trigger frequency, concurrency, and notification scope first.
10. **Investigate mount/render cost first for `VirtualizedList` warnings**: if the same range scrolls smoothly after loading, first reduce new-row React trees, batch-render parameters, and decoration subscriptions rather than optimizing `onScroll`.

### Guardrails

- Do not blindly increase `initialNumToRender`, `maxToRenderPerBatch`, or `windowSize` to preload content; this often concentrates stalls into larger commits.
- Selected/current state must not switch plain text to heavy interactive token trees in the same frame. Decouple styling feedback from rich hydration.
- Distant collocation/prefetch results must not change mounted-row token counts, keys, or wrapper structure.
- Successful audio seek is not proof of a responsive UI. Users first perceive whether pressed/selected row styling appears in the next frame.
- Emulator smoothness is not a substitute for physical-device verification. Test rapid flings, taps after scrolling, playback auto-follow, and repeated jumps together on a physical Android device.

### Useful Files

- `apps/mobile/app/player/[sourceType]/[contentId].tsx`
- `apps/mobile/src/features/player/UnifiedPlayerPanels.tsx`
- `apps/mobile/src/features/player/mobileUnifiedPlayerLayout.ts`

---

## 22. Small Continuous Animation Stutters (Equalizer / Pulsing Indicator)

### Symptom

Small continuously looping Mobile animations such as equalizers, playing indicators, or pulsing dots may occasionally stutter:

- One bar seems stuck midway briefly before continuing upward or downward.
- Staggered bars still pause or bounce unnaturally at loop boundaries.
- These effects are more noticeable on Android or when the JS thread is busy.

### Root Cause

`Animated.loop + Animated.sequence + setTimeout` is poorly suited to these small long-running animations. Even if every `Animated.timing` segment uses `useNativeDriver: true`, micro-stutters can remain at these boundaries:

- Staggered starts with `setTimeout` still depend on the JS thread.
- Keyframe boundaries in `Animated.sequence` repeatedly start the next timing segment.
- `Animated.loop` jumps back instantly if visual values have not returned to their initial values at the end of each cycle.
- Rhythms composed from multiple durations can make intermediate transitions look like pauses.

### Fix

Prefer `react-native-reanimated` to drive continuous animations on the UI thread:

- Keep one continuously repeated progress value per animated element.
- Loop progress at constant speed with `withRepeat(withTiming(1, { easing: Easing.linear }), -1, false)`.
- Derive visual values through phase/math, such as `Math.sin(progress * 2π + phase)`; vary only `phase`, `duration`, `minScale`, and `maxScale` between bars.
- Keep loop boundaries visually continuous: the end of one cycle and start of the next must map to the same scale.
- Animate only `transform` / `opacity`, such as `transform: [{ scaleY }]`, not layout properties like `height`, `margin`, or `padding`.
- For bottom-anchored bars, retain a fixed `height` and use `transformOrigin: "bottom"` with `scaleY`.

### Jest Setup

If a component begins importing `react-native-reanimated`, Mobile Jest must mock Reanimated/Worklets or it may fail with:

```text
WorkletsError: [Worklets] Native part of Worklets doesn't seem to be initialized.
```

The current Mobile Jest setup in `apps/mobile/src/test/jestSetup.ts` handles Reanimated/Worklets mocks. Confirm it still covers the required APIs before adding Reanimated component tests.

---

## 23. ReviewHub Cover Aspect Ratios and Footprints

### Symptom

Mobile ReviewHub hero/queue covers previously had these visual problems:

- Fixed-ratio cropping removed parts of book/article covers at the top/bottom or sides.
- Square podcast artwork became portrait-shaped or had excessive empty space when placed in book-poster proportions.
- After changing the image ratio, the right-hand button area collapsed in height, destabilizing the review card's visual balance.
- Combining `width: "100%"`, `maxWidth`, and `aspectRatio` in React Native can make Yoga calculate from the parent width first; height is less intuitively stable than in Web CSS.

### Root Cause

ReviewHub contains different content types and cannot use one thumbnail ratio for all of them:

- Reading/book covers are often portrait posters, but their actual ratios come from source images. Do not blindly apply `3 / 4`, `4 / 5`, or shelf-thumbnail ratios.
- Podcast artwork is usually `1 / 1`, but the ReviewHub entry layout needs a portrait poster footprint to preserve card height and button-area space.
- `resizeMode: "cover"` crops edges and suits fixed visual frames. `resizeMode: "contain"` preserves the full image but needs explicit background/border treatment for empty space.
- Relying only on NativeWind arbitrary classes or Web-style max-width combinations for critical dimensions makes width/height derivation more error-prone in physical-device RN layouts.

### Fix

The current ReviewHub approach is in `apps/mobile/src/features/review/screens/ReviewHubScreen.tsx`:

- Use RN `StyleSheet` for critical hero-cover dimensions, maximum width, corner radii, and frames rather than relying on NativeWind arbitrary classes.
- Preserve complete Reading/book/article covers in stable poster frames rather than forcing them into guessed crop ratios.
- Use two layers for Podcasts: an outer portrait poster footprint and an inner centered square artwork frame, displaying the image at a square ratio.
- To adjust visual height, change the outer footprint or square artwork size rather than making a square image pretend to be portrait.

### Guardrails

- Do not reuse shelf/grid thumbnail proportions directly for ReviewHub heroes. Entry cards need stable review affordances, not dense display.
- Do not combine `width: "100%"`, `maxWidth`, and `aspectRatio` on `Image` and assume RN calculates like Web. Give the outer frame explicit width/height or a maximum footprint when needed.
- Keep Podcast artwork visually square. If the page needs portrait space, use an outer poster frame and inner square frame.
- Before changing `cover`/`contain`, decide whether the goal is to fill the frame or show the complete image. Use `contain` when cover content must not be lost, and explicitly design for the resulting empty space.
- Inspect these visual regressions on an actual device/emulator. Unit tests cannot reliably cover the combination of source-image ratios, Yoga constraints, and real viewports.

---

## 24. Discontinuous or Stuttering Horizontal Swipes

### Symptom

Horizontal Mobile transitions between tabs, modes, carousel items, or pager pages may feel unsmooth:

- Content follows a dragging finger but visibly stutters on release.
- Faster animation still feels unsmooth; the same hitch merely happens faster.
- Old content disappears before new content appears, making the transition two separate actions instead of one continuous surface.
- Horizontal swipes sometimes interfere with vertical scrolling or button presses.

### Root Cause

The problem is usually the motion model, not excessive duration:

- Simulating paging with old-card exit → React state content replacement → new-card entrance creates visual and state discontinuities.
- Driving drag and release settling with different animated values causes position jumps on release.
- Calling `setState` immediately in the release frame makes React rerendering compete with UI-thread animation for critical frames.
- Raw touch handlers on `ScrollView` compete with scroll/press responders.
- If horizontal gestures exist only on content-height cards, space below a short title beside a longer-title card can fall outside the card tree, creating a gesture dead zone.
- `LegendList` multi-column layouts absolutely position and independently measure item containers. A short item's parent cannot stretch to its row's maximum height, so adding `flex: 1` to the card shell alone does not extend gestures to the full row height.
- An overly large `activeOffsetX` with a narrow `failOffsetY` rejects slightly diagonal horizontal swipes before activation, even when horizontal intent is clear on release.
- Unmounting inactive pages removes neighboring pages' real spatial positions, preventing continuous horizontal motion.

### Fix

Prefer modeling horizontal transitions as a real pager strip:

- Render all pages/panes side by side in one horizontal strip, with `overflow: "hidden"` on the outer viewport.
- Drive dragging and settling through the same `translateX` shared value; do not switch animation systems on release.
- Use `react-native-gesture-handler` for horizontal pans, such as `activeOffsetX` with `failOffsetY`, rather than raw touch handlers on scroll containers.
- For full-row swipe coverage, explicitly group data into two-column rows, render both cards in a real row wrapper, and attach the gesture to that row. It naturally adopts the taller card's height, making space below the shorter card part of the same gesture surface.
- Keep natural content layout inside cards. Do not force a two-line `minHeight` on every title just to enlarge gestures; rows with two single-line titles would gain meaningless title-to-time gaps.
- Blindly adding `flex: 1` inside a `LegendList` item is not an alternative. Only a shared wrapper that truly owns the entire row height can cover that area.
- Tune activation and failure thresholds together: use a smaller horizontal activation distance with a more tolerant vertical failure range. Still reject vertically dominated gestures at the end using `abs(translationX) > abs(translationY)`.
- Update `translateX` from a Reanimated shared value on the UI thread to follow the finger. React state stores only semantic state, such as the current mode/page.
- On release, first settle the strip to its target with `withSpring`, then commit React state in the animation callback.
- Tab presses move the same strip to the target index rather than reusing a fade-out/fade-in content-switch path.
- Apply damped displacement when swiping right past the first page or left past the last, rather than stopping completely or cutting off abruptly.
- Inactive panes may remain mounted for continuous animation, but disable interaction and accessibility traversal with `pointerEvents="none"`, `importantForAccessibility="no-hide-descendants"`, and `accessibilityElementsHidden`.

### Guardrails

- Faster animation is not the same as smoothness. Speed reduces sluggishness but cannot fix discontinuities caused by state switching.
- Do not combine `setState`, layout recalculation, and mounted-tree replacement in the critical release frame.
- Do not render only the current page and pretend it is a horizontal pager. Adjacent pages need real positions in the same coordinate system.
- Do not leave inactive panes tappable or queryable by tests/screen readers. Mounted does not mean interactive.
- Do not test only one large, perfectly horizontal swipe. Also cover short slightly diagonal swipes that switch, vertically dominated gestures that do not, both cards sharing a row gesture, and single-line titles without forced heights.
- If test mocks make `withTiming` / `withSpring` return immediately, invoke completion callbacks synchronously too, or the environment diverges from real Reanimated semantics.
- Unit tests protect state/rendering contracts only. Verify continuity, finger tracking, and release jank through actual swipes on an emulator/device.

---

## 25. LegendList v3 Content Turns Transparent but Remains Tappable After Paginated Source Changes

### Symptom

After a paginated list switches from existing content to an unloaded source, then receives new data from a loading/empty state, cards appear briefly and immediately go blank. The list remains scrollable, and `Pressable` areas in the blank space still open the correct details.

### Root Cause

`LegendList` v3 treats even explicit `initialScrollOffset={0}` as an initial-scroll session. During nonempty → empty → nonempty logical dataset changes, this meaningless zero-offset session can leave recycled containers' visible layer at `opacity: 0`. Nodes and hit areas remain mounted, producing invisible but tappable content.

### Fix And Guardrail

- Pass `undefined` or omit `initialScrollOffset` when there is no real position to restore; do not pass `0`.
- Pass this prop to `LegendList` only when the saved offset is strictly greater than 0; retain the existing behavior for nonzero scroll restoration.
- Do not hide this state issue by disabling `recycleItems`.
- Books Library regressions in `apps/mobile/src/features/sources/screens/BooksLibraryScreen.behavior.test.tsx` must verify lazy loading for the fixed `builtin:reading:local` shelf and nonzero scroll restoration on return from details.

---

## 26. Compact Mobile Actions and Dynamic Lists

- Use short, scannable chip labels for quick replies. Keep the full instruction only as the payload inserted into the input on tap. If a chip only fills the input, place Send immediately beside the input and reuse the product's existing composer visual language.
- Chips convey clickability through outline, touch area, pressed state, and selected state, not explanatory text such as `Tap here`. Long sentences that must remain fully visible should stack vertically and wrap naturally rather than being squeezed into horizontal rails.
- Chevrons mean navigation or expand/collapse, not apply or select. Variable-height text rows should reserve a fixed icon slot and anchor it when necessary so the icon is not pushed onto a separate line. Use explicit up/down icons for expanded/collapsed state.
- Short prompts use content-sized Bottom Sheets with a maximum height, not `flex: 1` or full-screen containers that create empty space. Previews holding uncommitted review state need bounded inner scrolling, nested scrolling, an explicit close action, and dismissal-by-drag disabled where it conflicts with inner scrolling.
- In the hosted RN tree of an `@expo/ui` Bottom Sheet, use static `StyleSheet` objects or static style arrays for critical background, padding, row/column direction, and touch dimensions. Pressed feedback must not own foundational layout.
- When replacing horizontal-rail content with potentially shorter content, explicitly reset scrolling to the start. Small, infrequently updated rails may remount the native `ScrollView` to reset it, avoiding clipped subviews retaining out-of-bounds blank space.
- When new content already communicates success, do not add a page-level success banner. Do not repeat information already expressed by adjacent controls in helper text.

---

## 27. Android Fabric Inline Text Fades

Android Fabric represents nested `Text` as virtual text nodes, so View/`Animated.Text` `opacity` may silently have no effect. For inline fades, preserve one parent `Text` layout flow and animate text-color alpha. Do not wrap fragments in `View` or use absolutely positioned duplicate text layers, which break natural wrapping or cause overlaps.

Treat `apps/mobile/src/components/{SimpleMarkdown,StreamingSimpleMarkdown}.tsx` as the source of truth for implementation parameters and scheduling rules rather than duplicating them here. Unit tests verify state and style values only; native painting and animation continuity still require physical Android-device recording.

---

## Quick Reference: NativeWind vs Tailwind Web

| Feature                      | Tailwind Web   | NativeWind v4                                                   |
| ---------------------------- | -------------- | --------------------------------------------------------------- |
| `bg-black/50`                | ✅             | ⚠️ Critical surfaces use themed RN styles + `rgbaToken(...)`    |
| `bg-opacity-50`              | ✅             | ⚠️ Use color alpha; RN `opacity` fades the whole subtree        |
| `bg-inherit`                 | ✅             | ❌ Use generated concrete semantic colors                       |
| `bg-current`                 | ✅             | ❌ Use generated concrete semantic colors                       |
| Conditional className        | ✅             | ⚠️ Warnings; use explicit styles                                |
| Dynamic template class names | ✅             | ❌ Use module-level `StyleSheet`                                |
| `border-white/10`            | ✅             | ⚠️ Use theme-selected fallbacks or explicit token border colors |
| flex-direction               | row (default)  | column (default)                                                |
| Low-opacity backgrounds      | ✅ (with blur) | ❌ Use tokenized opaque colors or Expo Blur                     |

---

## Best Practices for NativeWind

1. **Prefer Tailwind classes** for simple, static styles such as `p-4` and `rounded-xl`.
2. **Use explicit themed RN styles for opacity**: use `createThemedStyles` / `useThemedStyles` and `rgbaToken` for color alpha; native `opacity` fades the entire subtree.
3. **Keep class names extractable**: use complete static strings; resolve dynamic colors from the current theme.
4. **Use generated colors**: NativeWind presets own CSS variable formatting; native styles consume concrete values through `src/theme/` and `src/styles/`.
5. **Explicit flex direction**: always add `flex-row` or `flex-col`.
6. **Mobile backgrounds**: avoid very low-opacity backgrounds unless paired with `BlurView`.
7. **Test on physical devices**: emulators may differ in style rendering.
8. **Provide border-color fallbacks**: `border-*` token/alpha classes cannot carry critical visuals alone; add `borderColor` / `borderBottomColor` / `borderLeftColor`.
