# Mobile Development Pitfalls

> Mobile development pitfalls (2026-01).
>
> This document records problems and solutions encountered with NativeWind v4 + React Native + Expo SDK 54, including mobile styling, test environments, and small continuous animations.

---

## 1. React Version Conflicts

### Symptom

"Invalid hook call" runtime error when running mobile app.

### Root Cause

Multiple React versions (19.1.0 vs 19.2.4) in the monorepo workspace due to nested dependencies.

### Fix

**Option A**: Add `react` and `react-dom` as devDependencies in `packages/shared/package.json`:

```json
{
  "devDependencies": {
    "react": "19.1.0",
    "react-dom": "19.1.0"
  }
}
```

**Option B**: Use pnpm overrides in root `package.json`:

```json
{
  "overrides": {
    "react": "19.1.0",
    "react-dom": "19.1.0"
  }
}
```

---

## 2. NativeWind CSS Not Applied (White Screen)

### Symptom

App renders with no styles - white background, unstyled text.

### Root Cause

Mobile's `tailwind.config.js` had no custom color tokens defined, so classes like `bg-bg-base`, `text-text-primary` were ignored.

### Fix

**Step 1**: Add Cyber-Noir design tokens to `apps/mobile/global.css`:

```css
:root {
  /* Background Hierarchy */
  --color-bg-base: #050505;
  --color-bg-surface: #0a0a0a;

  /* Text Hierarchy */
  --color-text-primary: #e0e0e0;
  --color-text-secondary: #888888;
  --color-text-muted: #666666;

  /* ... all other tokens (same as web index.css) */
}
```

**Step 2**: Configure color tokens in `apps/mobile/tailwind.config.js`:

```js
module.exports = {
  content: ["./app/**/*.{js,jsx,ts,tsx}"],
  presets: [require("nativewind/preset")],
  theme: {
    extend: {
      colors: {
        bg: { base: "var(--color-bg-base)" },
        text: { primary: "var(--color-text-primary)" },
        accent: {
          primary: "rgb(var(--color-accent-primary) / <alpha-value>)",
        },
        // ... all other tokens
      },
    },
  },
};
```

**Step 3**: Configure Metro in `apps/mobile/metro.config.cjs`:

```js
const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");

const config = getDefaultConfig(__dirname);
module.exports = withNativeWind(config, { input: "./global.css" });
```

---

## 3. Android Emulator Crash — SafeAreaView edges Prop

### Symptom

App loads, shows splash, then immediately crashes on Android emulator.

### Log Error

```
Native crash in libreact_codegen_safeareacontext.so
at RNCSafeAreaViewShadowNode::adjustLayoutWithState()
```

### Root Cause

The `edges` prop on `SafeAreaView` (e.g., `edges={["top"]}`) causes a native crash in React Native 0.81.5 / Expo SDK 54.

### Fix

Remove all `edges` props from SafeAreaView components:

```jsx
// BEFORE (crashes)
<SafeAreaView className="flex-1" edges={["top"]}>

// AFTER (works)
<SafeAreaView className="flex-1">
```

**Affected files**: All screens using SafeAreaView with edges prop.

---

## 4. expo-notifications Removed in SDK 53+

### Symptom

App crashes on startup with:

```
expo-notifications: Android Push notifications functionality provided by expo-notifications was removed from Expo Go with the release of SDK 53. Use a development build instead of Expo Go.
```

### Root Cause

Expo Go SDK 53+ removed expo-notifications support.

### Fix

**Step 1**: Comment out imports in `apps/mobile/app/_layout.tsx`:

```tsx
// NOTE: expo-notifications removed from Expo Go in SDK 53+
// Uncomment when using Development Build
// import { notificationService } from "../src/services/NotificationService";
```

**Step 2**: Replace notification toggle in `apps/mobile/app/settings.tsx`:

```tsx
const toggleNotifications = async (value: boolean) => {
  Alert.alert(
    "Not Available",
    "Push notifications require a Development Build. This feature is disabled in Expo Go.",
  );
  setNotificationsEnabled(false);
};
```

**Step 3**: Re-enable when using Development Build (APK via `npx expo run:android`).

---

## 5. Missing react-native-safe-area-context

### Symptom

SafeAreaView renders but app crashes when navigating to screens using it.

### Root Cause

The package was only installed as a transitive dependency, not explicitly in `package.json`.

### Fix

Add explicit dependency to `apps/mobile/package.json`:

```json
{
  "dependencies": {
    "react-native-safe-area-context": "~5.6.0"
  }
}
```

**Important**: After changing dependencies:

```bash
npx expo prebuild --clean
npx expo run:android
```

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

Always clear Metro cache after config changes:

```bash
npx expo start --clear
# or manually delete node_modules/.cache
```

---

## 8. Android Emulator Instability

### Symptom

App crashes, freezes, or shows black screen on Android emulator.

### Context

Android x86 emulators are known to be unstable, especially with native modules and GPU rendering.

### Workaround

Use a real physical device for development:

```bash
# Connect via USB with USB debugging enabled
# Run and press 'a' to open on connected device
npx expo start

# Or use adb connect for wireless debugging
adb connect <device-ip>
```

---

## 9. Development Build vs Expo Go

| Feature                          | Expo Go            | Development Build     |
| -------------------------------- | ------------------ | --------------------- |
| Native modules (not in Expo SDK) | ❌ No              | ✅ Yes                |
| Background audio                 | ❌ No              | ✅ Yes                |
| Push notifications               | ❌ Removed SDK 53+ | ✅ Yes                |
| Build speed                      | Instant (download) | 3-10 minutes          |
| Debugging                        | Limited            | Full native debugging |

### Recommendation

For production features requiring native code, always use **Development Build**:

```bash
# Create development build
npx expo run:android

# Or build for distribution
eas build --profile development
```

Use **Expo Go** only for rapid prototyping of pure JS/React features.

---

## Quick Commands Reference

```bash
# Start development with cache clear
cd apps/mobile
npx expo start --clear --offline

# Build development APK
npx expo run:android

# Rebuild native code after dependency changes
npx expo prebuild --clean

# Install dependencies
pnpm install

# Clear problematic temp dirs
rm -rf node_modules/react-native-css-interop_tmp_*
```

---

## Related Files

- `apps/mobile/package.json` - Dependencies
- `apps/mobile/global.css` - Design tokens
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

NativeWind v4 **does not support** Tailwind alpha slash syntax, such as `bg-black/50` or `bg-accent-primary/20`.

### Fix

Use generated semantic tokens in a module-level `StyleSheet` to provide explicit RN styles; do not add raw color literals to production code:

```tsx
import { StyleSheet } from "react-native";

import { colorTokens, rgbaToken } from "../styles/tokens";

const styles = StyleSheet.create({
  scrim: {
    backgroundColor: rgbaToken(colorTokens.overlay.scrimRgb, 0.5),
  },
});

<View style={styles.scrim}>
  <Text>Content</Text>
</View>;
```

### Affected Code

```tsx
// BEFORE (broken)
<View className="bg-black/50" />

// AFTER (works and follows the current token contract)
<View style={styles.scrim} />
```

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

**Option A**: Use explicit style declarations (recommended)

```jsx
<Text className="text-sm text-text-muted" style={{ color: isCompleted ? "#6fe3b1" : undefined }}>
```

**Option B**: Choose different components based on state

```jsx
{
  isCompleted ? (
    <Text className="text-sm text-accent-primary">Completed</Text>
  ) : (
    <Text className="text-sm text-text-muted">To Read</Text>
  );
}
```

**Option C**: Control element visibility with `display`

```jsx
<CheckCircle
  size={14}
  color="#00FF94"
  style={{ display: isCompleted ? "flex" : "none" }}
/>
```

### Affected Code

```jsx
// BEFORE (warning)
<Text className={`text-sm font-bold ${isCompleted ? "text-accent-primary" : "text-text-muted"}`}>
  {title}
</Text>

// AFTER (clean)
<Text className="text-sm font-bold text-text-muted">
  {title}
</Text>
```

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

Use inline styles:

```jsx
// Before the fix
<View className={`w-2 h-full rounded-full bg-accent-${item.difficulty > 3 ? 'danger' : 'primary'}/20`} />

// After the fix
<View
  className="w-2 h-full rounded-full"
  style={{
    backgroundColor: item.difficulty > 3
      ? "rgb(var(--color-accent-danger))"
      : "rgb(var(--color-accent-primary))",
    opacity: 0.2
  }}
/>
```

### Color Variable Format

Configure RGB-format colors in `tailwind.config.js`:

```js
colors: {
  accent: {
    primary: "111 227 177",  // RGB format without commas
    danger: "255 107 107",
  }
}
```

Reference them with `rgb(var(--color-accent-primary))`.

---

## 13. Transparent Modal Background

### Symptom

Opening the book selector shows a transparent modal background with no visible scrim.

### Root Cause

NativeWind's `bg-black/50` syntax is not applied, leaving the background fully transparent.

### Fix

Use a fully inline-styled modal structure:

```tsx
<Modal
  visible={isBookModalVisible}
  transparent
  animationType="slide"
  onRequestClose={() => setIsBookModalVisible(false)}
>
  {/* Inline styles instead of Tailwind classes */}
  <View
    style={{
      flex: 1,
      justifyContent: "flex-end",
      backgroundColor: "rgba(0, 0, 0, 0.5)",
    }}
  >
    <View
      style={{
        backgroundColor: "#0a0f0d",
        borderTopLeftRadius: 24,
        borderTopRightRadius: 24,
        padding: 24,
        width: "100%",
        borderTopWidth: 1,
        borderColor: "rgba(255, 255, 255, 0.08)",
      }}
    >
      {/* Content */}
    </View>
  </View>
</Modal>
```

### Complete Example

See the library modal in `apps/mobile/src/features/sources/screens/BooksLibraryScreen.tsx`.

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

Use explicit color values:

```jsx
// BEFORE (web only)
<View className="bg-current" />

// AFTER (works on both)
<View style={{ backgroundColor: "currentColor" }} />
```

---

## 15. backgroundOpacity Plugin Disabled by Default

### Symptom

The `bg-opacity-XX` classes cannot be used to set opacity dynamically.

### Root Cause

NativeWind disables the `backgroundOpacity` plugin by default for performance.

### Fix

**Option A**: Enable the plugin in `tailwind.config.js`:

```js
module.exports = {
  corePlugins: {
    backgroundOpacity: true,
  },
};
```

**Option B**: Use inline styles directly (recommended for simple cases):

```jsx
<View style={{ opacity: 0.5 }}>
  <Text>Content</Text>
</View>
```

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

1. Move **critical card-shell styles** into a module-level `StyleSheet`:
   - Generate translucent backgrounds with `rgbaToken(colorTokens.*Rgb, alpha)`
   - Set `borderRadius`, `borderWidth`, and `borderColor` explicitly
   - Reuse generated `shadowTokens` / `elevation` when needed
2. Keep Tailwind classes for layout semantics—spacing, flex, and text hierarchy—not critical visual variables.
3. After token/class changes, explicitly clear the cache before verification:

```bash
npx expo start --clear
```

### Stability Rule (Recommended)

- **Card-shell first rule**: For components most sensitive to visual differences—main page cards, list cards, and section shells—prefer `StyleSheet` to make the appearance reliable.
- **Utility-class second**: Use className for structure/typography, not high-risk visual semantics such as alpha, complex conditional concatenation, or arbitrary values.

### Fix

**Option A**: Use generated opaque surfaces (recommended for best performance)

```tsx
import { surfaceStyles } from "../styles/surfaces";

<View className="rounded-xl" style={surfaceStyles.elevatedCard} />;
```

**Option B**: Wrap with `expo-blur`, while keeping the generated RN fallback on the inner view

```tsx
import { BlurView } from "expo-blur";

import { nativeWindFallbacks } from "../styles/nativeWindFallbacks";

<BlurView intensity={20} tint="dark" className="overflow-hidden rounded-xl">
  <View className="p-4" style={nativeWindFallbacks.whiteOverlay}>
    {/* Content */}
  </View>
</BlurView>;
```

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

Add explicit RN style fallbacks for every critical border. className can retain layout and semantic roles, but `style` must supply the actual border color:

```tsx
// BEFORE (may fall back to black)
<View className="rounded-2xl border border-white/10 bg-zinc-950/80" />

// AFTER (stable)
<View
  className="rounded-2xl border"
  style={nativeWindFallbacks.whiteBorder10}
/>

// Directional borders also need the matching directional color
<View className="border-b" style={nativeWindFallbacks.borderBottomSubtle} />
```

Prefer reusing `apps/mobile/src/styles/nativeWindFallbacks.ts` rather than hand-writing a color set on each page:

```tsx
import { nativeWindFallbacks } from "../../src/styles/nativeWindFallbacks";

<View className="rounded-2xl border" style={nativeWindFallbacks.whiteBorder10} />
<View className="border-b" style={nativeWindFallbacks.borderBottomSubtle} />
```

### Regression Tests

When adding or changing high-risk pages, add static regression tests for bare borders so `border` / `border-b` / `border-l` cannot exist only in className:

```tsx
expect(source).not.toMatch(
  /className="[^"]*border(?:-[blrtxy])?[^"}]*"(?![^>]*style=)/,
);
```

Existing reference tests:

- `apps/mobile/src/styles/nativeWindBorderFallback.test.ts`
- `apps/mobile/src/features/podcast/podcastTabBorders.test.ts`
- `apps/mobile/src/features/review/reviewBorders.test.ts`
- `apps/mobile/src/features/settings/settingsBorders.test.ts`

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
<SafeAreaView className="flex-1 bg-bg-base" style={surfaceStyles.page}>
  <ScrollView className="flex-1" style={surfaceStyles.pageBackground}>
    {/* content */}
  </ScrollView>
</SafeAreaView>
```

Do not place fixed-height vertical color bands behind scrolling content. For visual hierarchy, let cards/sections own their `backgroundColor`, borders, and shadows instead of simulating a gradient with page-level absolutely positioned bands.

### Regression Tests

Existing reference tests:

- `apps/mobile/src/styles/mobilePageBackground.test.ts`: full-screen `flex-1 bg-bg-base` containers must have an explicit RN `style`; foundation alpha classes such as `bg-bg-base/xx`, `bg-bg-surface/xx`, and `bg-bg-elevated/xx` are forbidden.
- `apps/mobile/src/components/nav/MobileNavBackdrop.test.tsx`: the Home background must not reintroduce fixed vertical wash bands.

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
13. **Study word / study phrase**: use pale yellow `rgba(255, 192, 0, 0.1)` with a real orange `borderBottomColor: "#e6a817"`.
14. **Collocation**: use a real black/translucent-black `borderBottomColor`, not `textDecorationColor`.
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

| Feature                      | Tailwind Web   | NativeWind v4                                                |
| ---------------------------- | -------------- | ------------------------------------------------------------ |
| `bg-black/50`                | ✅             | ❌ Use `StyleSheet` + `rgbaToken(...)`                       |
| `bg-opacity-50`              | ✅             | ❌ Use explicit RN `opacity`                                 |
| `bg-inherit`                 | ✅             | ❌ Use generated concrete semantic colors                    |
| `bg-current`                 | ✅             | ❌ Use generated concrete semantic colors                    |
| Conditional className        | ✅             | ⚠️ Warnings; use explicit styles                             |
| Dynamic template class names | ✅             | ❌ Use module-level `StyleSheet`                             |
| `border-white/10`            | ✅             | ⚠️ Use `nativeWindFallbacks` or explicit token border colors |
| flex-direction               | row (default)  | column (default)                                             |
| Low-opacity backgrounds      | ✅ (with blur) | ❌ Use tokenized opaque colors or Expo Blur                  |

---

## Best Practices for NativeWind

1. **Prefer Tailwind classes** for simple, static styles such as `p-4` and `rounded-xl`.
2. **Use explicit RN styles for opacity**: use `opacity` for plain opacity and module-level `StyleSheet` + `rgbaToken(colorTokens.*Rgb, alpha)` for color alpha.
3. **Avoid conditional className**: use `style` or render separate components for each state.
4. **RGB color variables**: use the `"111 227 177"` format with `rgb(var(--...))`.
5. **Explicit flex direction**: always add `flex-row` or `flex-col`.
6. **Mobile backgrounds**: avoid very low-opacity backgrounds unless paired with `BlurView`.
7. **Test on physical devices**: emulators may differ in style rendering.
8. **Provide border-color fallbacks**: `border-*` token/alpha classes cannot carry critical visuals alone; add `borderColor` / `borderBottomColor` / `borderLeftColor`.
