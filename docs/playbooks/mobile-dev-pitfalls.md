# Mobile Development Pitfalls

> 移动端开发踩坑记录 (2026-01)
>
> 本文档记录了使用 NativeWind v4 + React Native + Expo SDK 54 开发时遇到的问题和解决方案，包括移动端样式、测试环境和小型连续动画踩坑。

---

## 1. React 版本冲突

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

## 2. NativeWind CSS 不生效 (白屏)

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

## 3. Android 模拟器崩溃 - SafeAreaView edges Prop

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

## 4. expo-notifications 在 SDK 53+ 被移除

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

## 5. react-native-safe-area-context 缺失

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

## 6. pnpm 临时目录问题 (Windows)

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

## 7. Metro Bundler 缓存问题

### Symptom

Changes to `tailwind.config.js` or `global.css` not reflected in app.

### Fix

Always clear Metro cache after config changes:

```bash
npx expo start --clear
# or manually delete node_modules/.cache
```

---

## 8. Android 模拟器不稳定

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

## 10. NativeWind Alpha Slash Syntax 不生效

### Symptom

Modal 背景透明，显示为白屏而非半透明遮罩：

```jsx
// 不生效 - 背景透明
<View className="bg-black/50">
  <Text>Content</Text>
</View>
```

### Root Cause

NativeWind v4 **不支持** Tailwind 的 alpha slash 语法（如 `bg-black/50`、`bg-accent-primary/20`）。

### Fix

用生成的语义 token 在模块级 `StyleSheet` 中提供显式 RN 样式，不要在生产代码里新增原始颜色字面量：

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

## 11. 条件样式 (Conditional ClassName) 警告

### Symptom

NativeWind logs warnings about conditional styles:

```
NativeWind: Conditional classes are not currently supported
```

### Root Cause

使用三元表达式动态切换 className 会导致样式不稳定或警告：

```jsx
// 问题代码
<Text className={`text-sm ${isCompleted ? "text-accent-primary" : "text-text-muted"}`}>
```

### Fix

**Option A**: 使用显式样式声明（推荐）

```jsx
<Text className="text-sm text-text-muted" style={{ color: isCompleted ? "#6fe3b1" : undefined }}>
```

**Option B**: 根据状态选择不同的组件

```jsx
{
  isCompleted ? (
    <Text className="text-sm text-accent-primary">Completed</Text>
  ) : (
    <Text className="text-sm text-text-muted">To Read</Text>
  );
}
```

**Option C**: 使用 `display` 属性控制元素显示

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

## 12. 模板字符串动态类名

### Symptom

颜色不显示或显示为透明：

```jsx
// 问题
<View className={`bg-accent-${isDanger ? "danger" : "primary"}/20`} />
```

### Root Cause

NativeWind 无法解析动态拼接的类名，特别是结合 alpha 语法时。

### Fix

使用内联样式：

```jsx
// 修复前
<View className={`w-2 h-full rounded-full bg-accent-${item.difficulty > 3 ? 'danger' : 'primary'}/20`} />

// 修复后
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

### 颜色变量格式

在 `tailwind.config.js` 中配置 RGB 格式颜色：

```js
colors: {
  accent: {
    primary: "111 227 177",  // RGB 格式，无逗号
    danger: "255 107 107",
  }
}
```

使用时用 `rgb(var(--color-accent-primary))`。

---

## 13. Modal 背景透明问题

### Symptom

点击书籍选择器后，Modal 背景透明，看不到遮罩层。

### Root Cause

NativeWind 的 `bg-black/50` 语法不生效，导致背景完全透明。

### Fix

使用完整的内联样式 Modal 结构：

```tsx
<Modal
  visible={isBookModalVisible}
  transparent
  animationType="slide"
  onRequestClose={() => setIsBookModalVisible(false)}
>
  {/* 内联样式替代 Tailwind 类 */}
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
      {/* 内容 */}
    </View>
  </View>
</Modal>
```

### 完整示例

见 `apps/mobile/src/features/sources/screens/BooksLibraryScreen.tsx` 中的图书馆 Modal。

---

## 14. Web-Only 样式不生效

### Symptom

某些样式在 Native 上不生效：

```jsx
// Web only - 这些在 Native 上无效
<View className="bg-inherit" />
<View className="bg-current" />
```

### Root Cause

`bg-inherit` and `bg-current` are Web 专有属性，NativeWind 不支持。

### Fix

使用明确的颜色值：

```jsx
// BEFORE (web only)
<View className="bg-current" />

// AFTER (works on both)
<View style={{ backgroundColor: "currentColor" }} />
```

---

## 15. backgroundOpacity 插件默认禁用

### Symptom

无法使用 `bg-opacity-XX` 类动态设置透明度。

### Root Cause

NativeWind 为性能默认禁用了 `backgroundOpacity` 插件。

### Fix

**Option A**: 启用插件（在 `tailwind.config.js` 中）：

```js
module.exports = {
  corePlugins: {
    backgroundOpacity: true,
  },
};
```

**Option B**: 直接使用内联样式（推荐，简单场景）：

```jsx
<View style={{ opacity: 0.5 }}>
  <Text>Content</Text>
</View>
```

---

## 16. 低透明度背景在移动端显示为全透明 (Glassmorphism 失效)

### Symptom

在 Web 端显示为 Glassmorphism (毛玻璃) 效果的组件（如 `bg-bg-elevated`，对应 `rgba(255,255,255,0.05)`），在移动端显示为完全透明，导致文字看不清。

### Root Cause

React Native 没有原生的 CSS `backdrop-filter: blur(...)` 支持。低透明度背景（< 10%）如果没有模糊效果衬托，在移动端复杂背景上几乎不可见。

---

## 17. "改了但看起来没变" 的卡片样式假成功

### Symptom

在 mobile parity 调整中，代码 diff 明显变更，但真机/模拟器视觉几乎没有变化，尤其是卡片壳层（Library/Discover/Review/Stats/Settings）。

### Root Cause

这是三个因素叠加造成的：

1. **NativeWind 对部分 Tailwind 写法不稳定**
   - alpha slash (`bg-*/95`, `bg-*/90`, `bg-*/50`) 在部分场景会被忽略或退化。
   - 动态模板类名/复杂条件类名在 RN 侧提取不稳定，容易“编译通过但运行不生效”。
2. **关键视觉样式放在 className 上**
   - 卡片的核心属性（背景透明度、圆角细分、壳层边框）如果依赖上述不稳定 class，最终会回退到旧视觉。
3. **Metro 缓存放大误判**
   - 样式提取缓存导致你看到的是旧样式，误以为本次调整无效。

### Fix

1. 把**关键卡片壳层样式**迁移到模块级 `StyleSheet`：
   - 用 `rgbaToken(colorTokens.*Rgb, alpha)` 生成透明背景
   - 明确 `borderRadius`, `borderWidth`, `borderColor`
   - 需要时复用生成的 `shadowTokens` / `elevation`
2. Tailwind class 仅保留布局语义（间距、flex、文字层级），不要承载关键视觉变量。
3. 每次涉及 token/class 变更后，强制清理缓存验证：

```bash
npx expo start --clear
```

### Stability Rule (Recommended)

- **Card-shell first rule**: 对“视觉差异判断最敏感”的组件（页面主卡片、列表卡片、section shell），优先使用 `StyleSheet` 固化视觉。
- **Utility-class second**: className 用于结构/排版，不承担高风险视觉语义（alpha、复杂条件拼接、任意值）。

### Fix

**Option A**: 使用生成的实色 surface（推荐，性能最好）

```tsx
import { surfaceStyles } from "../styles/surfaces";

<View className="rounded-xl" style={surfaceStyles.elevatedCard} />;
```

**Option B**: 使用 `expo-blur` 包裹，但内层仍使用生成的 RN fallback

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

## 18. NativeWind 边框色退化为黑色

### Symptom

在真机或模拟器上，Podcast/Review/Settings 等页面的卡片、分隔线、按钮边框显示为黑色；Web 或截图 diff 看起来像是已经改过颜色，但 RN 运行时仍然渲染出黑边。

```tsx
// 风险写法：RN 侧可能没有可靠解析出边框颜色
<View className="rounded-2xl border border-white/10 bg-zinc-950/80" />
<View className="border-b border-border-subtle/60" />
```

### Root Cause

NativeWind 在 React Native 运行时对 `border-*` token、`border-*/xx` alpha slash、以及部分组合 class 的解析不够可靠。结果是布局类生效，但 `borderColor` 没有落到 RN style 上，React Native 使用平台默认边框色，视觉上通常表现为黑色边框。

### Fix

对所有关键边框显式补 RN style fallback。保留 className 做布局和语义可以，但真实边框颜色必须由 `style` 承担：

```tsx
// BEFORE (容易退黑)
<View className="rounded-2xl border border-white/10 bg-zinc-950/80" />

// AFTER (稳定)
<View
  className="rounded-2xl border"
  style={nativeWindFallbacks.whiteBorder10}
/>

// 分方向边框也要指定对应方向的颜色
<View className="border-b" style={nativeWindFallbacks.borderBottomSubtle} />
```

项目内优先复用 `apps/mobile/src/styles/nativeWindFallbacks.ts`，避免每个页面手写一套颜色：

```tsx
import { nativeWindFallbacks } from "../../src/styles/nativeWindFallbacks";

<View className="rounded-2xl border" style={nativeWindFallbacks.whiteBorder10} />
<View className="border-b" style={nativeWindFallbacks.borderBottomSubtle} />
```

### Regression Tests

新增或修改高风险页面时，给裸边框加静态回归测试，确保 `border` / `border-b` / `border-l` 不会只停留在 className 中：

```tsx
expect(source).not.toMatch(
  /className="[^"]*border(?:-[blrtxy])?[^"}]*"(?![^>]*style=)/,
);
```

现有参考测试：

- `apps/mobile/src/styles/nativeWindBorderFallback.test.ts`
- `apps/mobile/src/features/podcast/podcastTabBorders.test.ts`
- `apps/mobile/src/features/review/reviewBorders.test.ts`
- `apps/mobile/src/features/settings/settingsBorders.test.ts`

---

## 19. 首页背景看似透明或上下分层

### Symptom

Mobile Home 页面上下滑动时，背景看起来像从中间分隔：上半部分偏白，下半部分偏灰；用户会误以为页面背景仍然透明，或底色只铺了一部分。

### Root Cause

这类问题通常不是单一 `SafeAreaView` 透明，而是多个背景层叠加造成的：

1. 页面根节点或 `ScrollView` 只靠 `className="bg-bg-base"`，没有 RN `style` 兜底。
2. 内容滚动层本身透明，透出背后的绝对定位背景层。
3. 背景组件使用固定高度的 decorative wash band，例如上方 `bg.elevated`、中段 `bg.surface`，滚动时会看到固定色块边界。

### Fix

Home 和其他全屏页面必须有统一的 opaque foundation：

```tsx
<SafeAreaView className="flex-1 bg-bg-base" style={surfaceStyles.page}>
  <ScrollView className="flex-1" style={surfaceStyles.pageBackground}>
    {/* content */}
  </ScrollView>
</SafeAreaView>
```

背景组件不要在滚动内容背后放固定高度的垂直色块。需要视觉层次时，优先让卡片/section 自己承担 `backgroundColor`、边框和阴影，而不是用页面级绝对定位 band 模拟渐变。

### Regression Tests

现有参考测试：

- `apps/mobile/src/styles/mobilePageBackground.test.ts`：全屏 `flex-1 bg-bg-base` 容器必须有显式 RN `style`，并禁止 `bg-bg-base/xx`、`bg-bg-surface/xx`、`bg-bg-elevated/xx` foundation alpha 类。
- `apps/mobile/src/components/nav/MobileNavBackdrop.test.tsx`：Home 背景不得重新引入固定垂直 wash band。

---

## 20. Mobile Reading 高亮样式、白屏和性能回退

### Symptom

Mobile Reading 中曾连续出现这些问题：

1. 点击查询过的 study word / study phrase 不能和 Web 对齐，Web 是浅黄底加橙色 `border-bottom`，移动端经常变成浅黄底加黑色 underline。
2. collocation 的黑色下划线在某些方案里不可见。
3. 快速上下滚动 Reading 时，段落会短暂白屏，过一会儿才加载出来。
4. 某些 native text 方案会导致段落开头频繁闪动、正文加载出来后又消失，甚至只剩标题和开头图片。

### Failed Attempts

这些尝试已经验证过，不要重复走回去：

1. **RN inline `Text` + `textDecorationColor`**：Android 上 `textDecorationColor` 不可靠，underline 实际会跟文字颜色走，study highlight 会变成黑线。
2. **双层 nested `Text`**：外层设橙色 underline，内层把文字压回正文黑色，Android 仍然会把 underline 画成黑色；说明 underline paint 和内层文字 paint 绑定，无法用这种方式分离。
3. **只保留浅黄背景**：稳定但视觉不对齐 Web，study highlight 和 collocation 的差异不够明确。
4. **`includeFontPadding=false`**：对 RN `Text` 的 `borderBottom` 距离基本没有帮助，因为问题主要来自 token `lineHeight` 和 phrase 的垂直 padding。
5. **Android Expo native view (`TextView + SpannableString + LineBackgroundSpan`)**：理论上能画 background/border，但接入 Reading 主路径后出现 prop 顺序、测量和 recycling 不稳定，导致段落闪动、正文消失、高亮缺失。不要把这个实验模块留在主提交里。
6. **所有句子全量 rich/token 渲染**：会把每个 paragraph cell 都变成重 token tree；即使 token 只是 plain-styled skeleton，快速滚动时虚拟列表压力也会变大，出现更长时间白屏和延迟加载。
7. **回到全量 token-level `Pressable`**：此前 profiler 已证明这是 1-3 秒慢 commit 的主要来源，不能恢复为默认路径。
8. **短 study phrase 合并成单个 `Text` token**：点击 `tyranny of` 这类 collocation 后会把短语变成一个不可自然换行的 RN `Text`，导致宽度突变、换行变化，甚至第二个词被裁剪不可见。
9. **把 `FlatList` 批量参数调大来“预加载更多”**：真机观察显示卡顿集中在滚动条向后加载新内容时，加载完同一区间继续滚动不卡；这说明瓶颈是新 paragraph cell 的挂载/测量/token tree render 峰值，不是普通 `onScroll`。`initialNumToRender=6` / `maxToRenderPerBatch=3` 仍会有加载边界卡顿，`1/1/100ms` 把工作摊开后更顺。

### Root Cause

Web 的 `background + border-bottom` 是 DOM/CSS inline box 能力；React Native Android 的 inline `Text` 不等价：

- `textDecorationColor` 不稳定，underline 颜色无法和文字颜色可靠分离。
- `borderBottom*` 在 nested inline `Text` 上不能像 Web 一样自然工作。
- 用 native view 取代正文文本会进入虚拟列表 recycling/measurement 边界，风险比样式收益更高。
- 把所有句子都 token 化会放大 React tree 和 layout 成本，快速滚动时会白屏；plain-styled token skeleton 也不能作为默认 off-window 路径。
- `VirtualizedList: large list that is slow to update` 伴随滚动条向后加载时卡顿，通常表示新 cell mount/render 太重；如果加载完成后继续滚动不卡，优先调批量挂载和轻量占位，不要先优化 `onScroll`。

### Final Working Approach

当前有效方案分布在 `apps/mobile/app/reading/[id].tsx`、`NativeReadingRenderer.tsx`、`NativeParagraphBlock.tsx` 和 `NativeSentence.tsx`：

1. **正文 Reading 使用保守 `FlatList`**：paragraph cell 是动态高度，正文路径禁用 clipped subviews；过期回收/裁剪测量会表现为下一段覆盖上一段或段间大空白后恢复。page/image reading 可单独保留 LegendList recycling。
2. **真实 cell layout 是定位基础**：`NativeReadingRenderer` 用 `CellRendererComponent` 记录真实 cell `y/height`，同时必须把 `onLayout` 转发给 `VirtualizedList`；不要把 estimated offset fallback 当成 collocation 加载或恢复定位的主方案。
3. **批量挂载极小化**：真机验证当前正文路径应保持 `initialNumToRender={1}`、`maxToRenderPerBatch={1}`、`updateCellsBatchingPeriod={100}`、`windowSize={5}`。这会让新内容加载更分散，代价是极快 fling 时可能更依赖轻量占位和后续 hydrate；不要凭直觉调大批量参数。
4. **滚动中新挂载非 critical 段落可 lightweight**：active scroll 中、尚未 viewable 且不在 restore/critical range 的 paragraph 可以先渲染普通 `Text`，不订阅 collocation snapshot，不构建 token spans；停滚后用 `scrollRenderEpoch` hydrate 成完整 semantic token tree。这个优化只用于摊平加载边界峰值，不是恢复长期 rich/plain 点击 gate。
5. **普通 Reading 的交互态 paragraph 使用 semantic token tree**：稳定/可交互的 mounted paragraph 按 word/space/punctuation token spans 渲染，word token 挂 lookup `onPress`。Article Review 的 `highlighted` lookup scope 是窄例外：没有可见 review target/collocation 的句子复用 inline plain renderer，只有实际可查高亮的句子挂 token tree。
6. **删除滚动状态拥有的 rich/plain/visualRich/interactive 点击 gate**：`richSentenceWindow`、`interactiveSentenceIndex`、滚动 idle、collocation notification 都不能决定普通 Reading token 是否可点；它们最多影响预加载或视觉刷新策略。Article Review 的 highlighted-only 规则是产品 scope，不是滚动窗口。
7. **普通 Reading collocation 只做 decoration**：collocation 到达后只改 underline/background/lookup target，不改变 token 数量、token key、font/lineHeight/padding/margin 或 wrapper 结构。Article Review 允许无高亮句子从 plain inline renderer 一次 hydrate 为 stable token renderer，但高亮短语本身仍必须保持 word/space/word 边界。
8. **点击时有条件读取最新 collocation store**：只有当前渲染目标仍是 base `word` / `vocab` 时，token press 才用 sentence word index 查询当前 store 中覆盖该词的 collocation，以覆盖“数据已到但 decoration 通知尚未提交”的窗口。已经明确渲染成 study word、study phrase、wordbook phrase 或 collocation 时，屏幕上的 lookup target 必须优先，不能被另一个重叠 collocation 覆盖。
9. **collocation 加载和句子可见性解耦**：article/focus/bootstrap ready 后由 item range + lookahead + restore critical range 确定性加载，不依赖句子级 visible tracking；正文先到时 word lookup 也必须立即可用。
10. **前台近处优先，远处后台预取**：current-screen / near-window collocation 用 foreground load，远处 lookahead 只走 `prefetchCollocations`，避免远处 pending 队列拖慢即将看到的句子。
11. **通知策略只影响视觉刷新**：restore critical range、当前屏和滚动方向前方可尽快通知并局部刷新；远离窗口的预取结果不要触发大范围 rerender。`FlatList extraData` 不承载 collocation 全局版本，collocation 数据更新通过 paragraph 内部订阅局部刷新。
12. **RN fallback rich 句子使用 `View flexWrap + Text token`**：不用 inline `textDecorationLine` 画 study underline，而是每个 token `Text` 自己带真实 `borderBottomColor`。
13. **study word / study phrase**：使用浅黄底 `rgba(255, 192, 0, 0.1)` 加真实橙色 `borderBottomColor: "#e6a817"`。
14. **collocation**：使用真实黑色/半透明黑 `borderBottomColor`，不要依赖 `textDecorationColor`。
15. **line placement**：token 自身 `lineHeight` 要低于句子正文行高，让 border 靠近文字；再用 `marginBottom` 补回行间距。当前经验值是 token `lineHeight: 22`，并用 `sentenceTextStyle.lineHeight - tokenLineHeight` 补足行高。
16. **study phrase 不要加 `paddingVertical`**：垂直 padding 会把 border 推远，导致和 Web 差异明显。
17. **study phrase 保持词边界**：点击 collocation 后只改样式，不要把短语合并为单个 token；继续按 word / space / word 切分，避免宽度突变和 RN 内部换行裁剪。
18. **native text view 不进主路径**：不要重新引入 `LumoraReadingText` / `LumoraReadingTextView`，除非重新做完整测量/recycling 验证。

### Guardrails

- 不要用 `textDecorationLine` 实现 study highlight 的橙色下划线；Android 会退成黑线。
- 不要把短 study phrase 合并成单个 RN `Text`；点击前后 token 结构必须稳定，只有样式变化。
- 不要恢复“全局 scroll idle 后才加载 collocation”的 gate；请求可以在滚动中继续，视觉通知可以局部延迟，但点击 lookup 不能延迟。
- 不要用最新 collocation store 覆盖已渲染的显式 study/collocation target；重叠短语场景中，弹窗词条必须和用户实际看到并点击的高亮一致。
- 不要让远处预取结果通过 `FlatList extraData` 触发全列表刷新；collocation 通知必须尽量局部化。
- 不要把滚动中新挂载的 lightweight rows 变成长期状态；停滚后必须 hydrate，且普通 Reading 的 critical/current rows 不能为了性能长期失去 token lookup。Article Review 无可见 lookup 高亮的 sentence-level plain path 不属于该滚动 gate。
- 不要恢复由滚动、可见窗口或 hydration 状态决定的 mounted-row 点击 gate；如果普通 Reading semantic token tree 仍有性能问题，优先保持 `1/1/100ms` 批量设置、减少 paragraph chunk 句数或进入 native attributed text 方案。Article Review 仅可按 `interactiveLookupScope="highlighted"` 和实际可见 lookup 高亮选择 sentence-level plain renderer。
- 不要只在模拟器或截图上判断 Reading 性能；快速上下滚动、恢复阅读、collocation level 切换和点击查询都要手动过一遍。
- 新增 native text rendering 前，必须先证明它在虚拟列表 recycling、动态高度测量、prop 批量更新、快速滚动和恢复定位下稳定。
- 把 memoized renderer 的引用稳定视为性能契约：底层数据没有变化时，传给 paragraph/sentence 的数组、Set、对象和 callback 不应只因为父组件重渲染而换引用。
- 按源数组 identity 缓存过滤结果时，源数组必须是 immutable/replaced-on-write；如果调用方会原地修改数组，必须改用显式 version 或内容 key 失效缓存。
- 不要在 sentence/token/collocation 热循环里重复构造 `RegExp`、`Intl` formatter、parser 或其他不可变工具；提升到模块级或按配置缓存，并用结构性测试约束构造次数。
- `onContentSizeChange`、layout 和 `onScroll` 可能乱序到达。对只增不减的 pinned content，不要让携带旧 `contentSize` 的 scroll event 覆盖较新的已测量高度。
- lazy/pinned renderer 必须限制单次手势和单次 scheduler turn 的追加规模；一次 near-bottom 判断不能通过过期几何递归挂载大量 rich chunks。
- 性能回归测试优先断言稳定引用、构造次数、通知范围、批量上限和乱序事件行为，不要用易抖动的毫秒阈值替代真机验收。
- 通用排障顺序和证据解释见 [Mobile React Profiler Playbook](mobile-react-profiler.md#interaction-stall-sop)。

### Useful Files

- `apps/mobile/src/features/reading/native/NativeSentence.tsx`
- `apps/mobile/src/features/reading/native/NativeParagraphBlock.tsx`
- `apps/mobile/src/features/reading/native/NativeReadingRenderer.tsx`
- `apps/mobile/src/features/reading/native/NativePinnedReadingRenderer.tsx`
- `apps/mobile/src/features/reading/native/renderSentenceTokens.tsx`
- `packages/shared/src/utils/collocationHighlight.ts`

---

## 21. Mobile Transcript / Large List JS 线程阻塞

### Symptom

移动端 transcript、subtitle、review sentence list 等长列表出现这些现象时，不要只从网络请求数量判断问题：

- 快速滚动后出现 `VirtualizedList: You have a large list that is slow to update`。
- 新区域像是在等待加载，滚动边界卡住或短暂白屏。
- 停滚后点击某一行，音频/业务动作已经执行，但选中样式、当前行高亮或附近装饰晚一拍出现。
- 播放中的 auto-follow 在用户滚动或等待加载时把列表拉回旧位置。

### Root Cause

这类问题通常是 JS thread 上的同步渲染峰值，而不只是请求慢：

- 每个可见 row 都构建 token tree、`Pressable`、订阅 store，会让新 cell mount 变重。
- collocation/highlight 等装饰结果返回后，如果通过全局版本、`extraData` 或不稳定 render callback 触发大范围 rerender，会放大卡顿。
- 点击 row 时如果同一帧同时做选中样式、seek 状态更新、bridge 调用、analytics、装饰预加载和 rich token 切换，视觉反馈会被排队。
- `scrollToIndexFailed` 在用户滚动期间 fallback 到最高已测量行或 0，会表现为“突然自动回去”。
- `requestAnimationFrame` / `setTimeout` 只能错峰，不能替代减少同步工作；JS thread 忙时它们也会延迟。

### Working Approach

长列表交互路径要按优先级拆开：先响应用户可见反馈，再做音频/网络/装饰工作。

1. **滚动中保持轻量 row**：非 critical row 只渲染普通 `Text` 和必要的低成本高亮；不要订阅 collocation snapshot，不构建 token spans，不创建 token-level `Pressable`。
2. **rich window 要有明确边界**：只让当前播放行、选中行或小半径邻近行渲染 collocation/semantic token tree。半径变大前必须真机快速滚动验证。
3. **显示范围和点击范围分离**：可以在当前行 `+/-N` 显示 collocation preview，但 lookup 点击能力应保持在真正需要交互的行，避免每个 preview row 都生成大量 pressable token。
4. **render callback 必须稳定**：不要让 `renderItem` 或 row 的 `renderText` callback 捕获 active index、playback seconds、collocation version 等高频变化。把这些状态降成 row-level boolean props，并让 memo 比较只重渲染状态实际变化的 row。
5. **局部订阅，不全局刷新**：collocation store 更新应通知相关句子/row；不要用列表级 `extraData`、全局 cache version 或父组件大对象变化刷新整批 mounted rows。
6. **滚动期间合并可见窗口加载**：`onViewableItemsChanged` 只记录最后可见窗口；active scroll 中不要每一屏都触发 foreground batch。停滚/idle 后再加载最后窗口。当前播放行及小范围邻近行可以单独即时加载。
7. **点击反馈优先**：row press 先取消 pending auto-scroll/collocation flush，先提交选中样式；seek、analytics、预加载和 rich hydration 放到下一帧或低优先级任务。不要在 press handler 的同一同步段里切换重 token tree。
8. **auto-follow 尊重用户滚动**：用户拖动、fling、等待加载或刚点击 row 时，清掉 pending `scrollToIndex` retry，并延长 suppress window。`onScrollToIndexFailed` 在用户滚动期间不要 fallback 到旧测量位置或 0。
9. **batch API 不等于无卡顿**：后端 batch 能减少请求数，但如果多个 batch 并发返回后触发大量 row render，仍会卡。先控制触发频率、并发范围和通知范围。
10. **`VirtualizedList` warning 先看 mount/render 成本**：如果加载完成后同一区间继续滚动不卡，优先减少新 row mount 的 React tree、批量渲染参数和装饰订阅，不要先优化 `onScroll`。

### Guardrails

- 不要为了“提前加载”盲目调大 `initialNumToRender`、`maxToRenderPerBatch` 或 `windowSize`；这常把卡顿集中到更大的 commit。
- 不要让 selected/current 状态直接导致同一帧从 plain text 切到 rich interactive token tree；样式反馈和 rich hydration 要解耦。
- 不要让远处 collocation/prefetch 结果改变 mounted row 的 token 数量、key 或 wrapper 结构。
- 不要把音频 seek 成功当作 UI 已响应；用户首先感知的是 row pressed/selected 样式是否在下一帧出现。
- 不要用模拟器流畅度替代真机验证；这类问题必须用 Android 真机快速 fling、停滚点击、播放 auto-follow、连续跳转一起测。

### Useful Files

- `apps/mobile/app/player/[sourceType]/[contentId].tsx`
- `apps/mobile/src/features/player/UnifiedPlayerPanels.tsx`
- `apps/mobile/src/features/player/mobileUnifiedPlayerLayout.ts`

---

## 22. 小型连续动画卡顿 (Equalizer / Pulsing Indicator)

### Symptom

移动端 equalizer、playing indicator、pulsing dots 这类很小的持续循环动画会偶发卡顿：

- 某根柱子像是卡在中间一小段时间，然后才继续上升或下降。
- 多根柱子本来做了错峰，但仍可能在循环边界出现不自然的停顿或回弹。
- 在 Android 或 JS thread 忙时更容易被肉眼感知。

### Root Cause

`Animated.loop + Animated.sequence + setTimeout` 不适合做这种长期持续的小动画。即使每段 `Animated.timing` 使用 `useNativeDriver: true`，仍然可能在这些边界出现微卡：

- `setTimeout` 启动错峰仍依赖 JS thread。
- `Animated.sequence` 的 keyframe 段落边界会反复重启下一段 timing。
- `Animated.loop` 每轮结束时如果视觉值没有回到初始值，会出现瞬间回跳。
- 用多段 duration 拼出节奏时，中间段切换可能被感知为停顿。

### Fix

优先使用 `react-native-reanimated` 在 UI thread 上驱动连续动画：

- 每个 animated element 只维护一个连续 repeated progress value。
- 用 `withRepeat(withTiming(1, { easing: Easing.linear }), -1, false)` 让 progress 匀速循环。
- 用 phase/math 派生视觉值，例如 `Math.sin(progress * 2π + phase)`，不同柱子只调整 `phase`、`duration`、`minScale`、`maxScale`。
- loop 边界必须视觉连续；周期结束和下个周期开始应该映射到同一个 scale。
- 只动画 `transform` / `opacity`，例如 `transform: [{ scaleY }]`，不要动画 `height`、`margin`、`padding` 等 layout 属性。
- 如果需要底部锚定的柱状动画，保留固定 `height`，使用 `transformOrigin: "bottom"` 加 `scaleY`。

### Jest Setup

如果组件开始 import `react-native-reanimated`，Mobile Jest 环境需要 mock Reanimated/Worklets，否则可能报：

```text
WorkletsError: [Worklets] Native part of Worklets doesn't seem to be initialized.
```

当前 Mobile Jest setup 在 `apps/mobile/src/test/jestSetup.ts` 中处理 Reanimated/Worklets mock。新增 Reanimated 组件测试前先确认该 setup 仍覆盖对应 API。

---

## 23. ReviewHub 封面比例和占位

### Symptom

ReviewHub 移动端 hero/queue 封面曾出现这些视觉问题：

- 书籍、文章封面被固定比例裁切，真实封面上下或左右内容丢失。
- podcast artwork 本来是正方形，但套用书籍 poster 比例后被拉成竖图或留下过多空白。
- 调整图片比例后，右侧按钮区域高度跟着塌陷，导致 review card 视觉重心不稳。
- 在 React Native 中组合 `width: "100%"`、`maxWidth`、`aspectRatio` 时，Yoga 可能先按父宽度参与计算，高度不像 Web CSS 那样直觉稳定。

### Root Cause

ReviewHub 同时承载不同内容类型，不能用同一个缩略图比例处理：

- Reading/book covers 往往接近竖向 poster，但具体比例来自源图片，不能盲目套 `3 / 4`、`4 / 5` 或书架缩略图比例。
- Podcast artwork 通常是 `1 / 1`，但 ReviewHub 的 entry layout 需要保留竖向 poster footprint 来维持卡片高度和按钮区空间。
- `resizeMode: "cover"` 会裁边，适合固定视觉 frame；`resizeMode: "contain"` 保留完整图片，但需要显式背景/边框处理留白。
- 关键尺寸如果只靠 NativeWind 任意类或 Web 式 max-width 组合，真机 RN layout 更容易出现宽高推导差异。

### Fix

当前 ReviewHub 方案在 `apps/mobile/src/features/review/screens/ReviewHubScreen.tsx`：

- 用 RN `StyleSheet` 承担 hero 封面关键尺寸、最大宽度、圆角和 frame，不把核心尺寸交给 NativeWind 任意类。
- Reading/book/article 封面优先保留完整图片，用稳定 poster frame 承载图片，而不是强行裁成某个猜测比例。
- Podcast 拆成两层：外层保持竖向 poster footprint，内层居中正方形 artwork frame，图片用正方形比例显示。
- 若需要调整视觉高度，优先调外层 footprint 或 square artwork size，不要让方图本身假装成竖图。

### Guardrails

- 不要把书架/grid 缩略图比例直接复用到 ReviewHub hero；入口卡片的目标是稳定 review affordance，不是密集陈列。
- 不要在 `Image` 上同时堆 `width: "100%"`、`maxWidth`、`aspectRatio` 后假设 RN 会和 Web 一样计算；需要时给外层 frame 一个明确 width/height 或 max footprint。
- Podcast artwork 保持视觉正方形；如果页面需要竖向占位，用 outer poster frame + inner square frame。
- 调整 `cover`/`contain` 前先判断目标是“填满 frame”还是“展示完整图片”。封面内容不可丢时用 `contain`，但必须接受并设计留白。
- 这类视觉回归要用真机/模拟器实际看 layout；单元测试很难覆盖图片源比例、Yoga 约束和真实 viewport 组合。

---

## 24. 横向滑动切换不连贯或卡顿

### Symptom

移动端 tab、mode、carousel、pager 这类横向切换看起来不顺：

- 手指拖动时能动，但松手后有明显顿挫。
- 动画变快后仍然“不丝滑”，只是更快地卡一下。
- 旧内容先消失、新内容再出现，切换像两段动作而不是一个连续表面。
- 横滑偶尔干扰纵向滚动或按钮点击。

### Root Cause

这类问题通常不是 duration 太长，而是运动模型不对：

- 用“旧卡片退出 -> React state 换内容 -> 新卡片进入”模拟分页，会在视觉和状态上制造断点。
- 拖动和松手 settle 驱动不同的 animated value，释放时容易出现位置跳变。
- 在 release 当帧立即 `setState`，会让 React rerender 和 UI thread 动画竞争关键帧。
- 在 `ScrollView` 上挂 raw touch handler，容易和滚动/press responder 抢事件。
- 横滑只挂在高度随内容变化的 card 上时，短标题一侧相对同排长标题留下的区域可能位于 card tree 之外，因此成为手势死区。
- `LegendList` 多列布局会绝对定位并独立测量 item container；短 item 的父容器没有同排最大高度可供拉伸，所以只给 card shell 加 `flex: 1` 并不能把手势区撑到行高。
- `activeOffsetX` 太大而 `failOffsetY` 太小，会让稍有纵向偏移的横滑在激活前就失败，即使松手时明显是横向意图。
- 非当前 page 被卸载后，邻近页面没有真实空间位置，无法形成连续横向运动。

### Fix

优先把横向切换建模成一个真实 pager strip：

- 所有 page/pane 并排渲染在同一个横向 strip 中，外层 viewport `overflow: "hidden"`。
- 拖动和 settle 都只驱动同一个 `translateX` shared value；不要在 release 时切换到另一套动画。
- 用 `react-native-gesture-handler` 识别横向 pan，例如 `activeOffsetX` 配合 `failOffsetY`，不要在滚动容器上手写 raw touch。
- 需要整排都可横滑时，把数据显式组成双列 row，由一个真实 row wrapper 渲染两张卡，并把手势挂在 row 上。row 自然采用较高卡片的高度，短卡片下方的空白也属于同一手势 surface。
- 卡片内部继续按内容自然排版；不要为了扩大手势区给所有标题强制两行 `minHeight`，否则同排都是单行标题时会制造无意义的标题—时间间距。
- `LegendList` item 内盲目添加 `flex: 1` 也不是替代方案；只有真正拥有整行高度的共同 wrapper 才能覆盖这个区域。
- 联动调整激活与失败阈值：较小的横向激活距离配合更宽容的纵向失败范围；结束时仍以 `abs(translationX) > abs(translationY)` 拒绝纵向主导手势。
- 用 Reanimated shared value 在 UI thread 上跟手更新 `translateX`；React state 只保存语义状态，例如当前 mode/page。
- 松手后先让 strip 用 `withSpring` settle 到目标位置，再在 animation callback 中提交 React state。
- tab 点击也移动同一个 strip 到目标 index，不要复用“淡出/淡入换内容”的路径。
- 第一页继续右滑、最后一页继续左滑时加阻尼位移，而不是完全不动或突然截断。
- 非当前 pane 可以保持 mounted 以支持连续动画，但应禁用交互和读屏遍历：`pointerEvents="none"`、`importantForAccessibility="no-hide-descendants"`、`accessibilityElementsHidden`。

### Guardrails

- 不要把“动画更快”当成丝滑；速度只能减少拖沓，不能修复状态切换造成的断点。
- 不要在 release 的关键帧同时做 `setState`、重新计算 layout、切换 mounted tree。
- 不要只渲染当前 page 再假装横滑；相邻 page 必须在同一坐标系里有真实位置。
- 不要让非当前 pane 保持可点击或可被测试/读屏查询到；mounted 不等于 interactive。
- 不要只测试一次大幅、完全水平的 swipe；回归测试还应覆盖短距离轻微斜滑可切换、纵向主导手势不切换、同排两张卡共享同一手势，以及单行标题没有强制高度。
- 测试 mock 若让 `withTiming` / `withSpring` 立即返回，也要同步调用 completion callback，否则测试环境会偏离真实 Reanimated 语义。
- 单元测试只能兜住状态和渲染契约；连贯性、跟手感和 release jank 必须在模拟器/真机上实际滑动确认。

---

## 25. LegendList v3 分页切源后内容透明但仍可点击

### Symptom

分页列表从已有内容切到尚未加载的 source，再由 loading/empty 状态补入新数据后，卡片会短暂出现并立刻变成空白。列表仍可滚动，空白位置的 `Pressable` 也仍能打开正确详情。

### Root Cause

`LegendList` v3 会把显式的 `initialScrollOffset={0}` 也视为一个 initial-scroll session。列表经历“非空 -> 空 -> 非空”的逻辑数据集切换时，这个无意义的零偏移 session 可能让 recycled containers 的可见层停在 `opacity: 0`；节点和点击区域并未卸载，所以会出现“看不见但点得到”。

### Fix And Guardrail

- 没有真实恢复位置时传 `undefined` 或直接省略 `initialScrollOffset`，不要传 `0`。
- 只有保存的偏移严格大于 0 时才向 `LegendList` 传该 prop；非零滚动恢复仍按原逻辑执行。
- 不要用关闭 `recycleItems` 掩盖这个状态问题。
- Books Library 回归覆盖在 `apps/mobile/src/features/sources/screens/BooksLibraryScreen.behavior.test.tsx`，需验证固定 `builtin:reading:local` shelf 的懒加载和非零详情返回恢复。

---

## 26. 移动端紧凑操作与动态列表

- Quick reply 使用短而可扫读的 chip 标签；完整指令只作为点击后写入输入框的 payload。仅用于填充输入框时，发送控件必须紧邻输入框，并复用产品已有的 composer 视觉语法。
- Chip 自身通过轮廓、触控面积、pressed 和 selected 状态表达可点击性，不依赖 `Tap here` 一类说明文字。必须完整展示的长句应纵向排列并自然换行，不要塞进横向 rail。
- Chevron 只表示导航或展开/收起，不表示应用或选择。可变高度文本行应为图标预留固定槽位，必要时将图标锚定，避免被挤到单独一行；展开态使用明确的上、下图标。
- 短 prompt 使用内容自适应且有最大高度的 Bottom Sheet，不用 `flex: 1` 或全屏容器硬撑空白。承载未提交审核状态的 preview 应使用有界内部滚动、nested scrolling 和明确关闭操作，并禁用与内部滚动冲突的下拉关闭。
- 在 `@expo/ui` Bottom Sheet 的 hosted RN tree 内，背景、padding、行列方向和触控尺寸等关键样式使用静态 `StyleSheet` 对象或静态 style array；pressed 反馈不要承载基础布局。
- 横向 rail 内容被替换且新内容可能更短时，显式把滚动位置重置到起点；低频小型 rail 可以通过 remount 原生 `ScrollView` 完成重置，并避免 clipped subviews 保留越界空白。
- 新内容本身足以表达成功时，不再叠加页面级成功 banner；相邻控件已经表达的信息也不要用辅助文案重复一遍。

---

## 27. Android Fabric 内联文字渐变

Android Fabric 将 nested `Text` 表示为 virtual text node，View/`Animated.Text` 的 `opacity` 可能静默无效。内联淡入应保留单一父 `Text` 排版流并动画文字颜色 alpha；不要用 `View` 包裹片段，也不要用绝对定位的重复文字层，否则会破坏自然换行或造成重叠。

实现参数和调度规则以 `apps/mobile/src/components/{SimpleMarkdown,StreamingSimpleMarkdown}.tsx` 为准，不在本文重复。单元测试只能验证状态与样式值；原生绘制和动画连贯性仍需 Android 真机录像验证。

---

## Quick Reference: NativeWind vs Tailwind Web

| 功能              | Tailwind Web | NativeWind v4                                     |
| ----------------- | ------------ | ------------------------------------------------- |
| `bg-black/50`     | ✅           | ❌ 用 `StyleSheet` + `rgbaToken(...)`             |
| `bg-opacity-50`   | ✅           | ❌ 用显式 RN `opacity`                            |
| `bg-inherit`      | ✅           | ❌ 用生成的具体语义颜色                           |
| `bg-current`      | ✅           | ❌ 用生成的具体语义颜色                           |
| 条件 className    | ✅           | ⚠️ 警告，用显式样式                               |
| 模板动态类名      | ✅           | ❌ 用模块级 `StyleSheet`                          |
| `border-white/10` | ✅           | ⚠️ 用 `nativeWindFallbacks` 或显式 token 边框颜色 |
| flex-direction    | row (默认)   | column (默认)                                     |
| 低透明度背景      | ✅ (有 blur) | ❌ 用 token 化实色或 Expo Blur                    |

---

## Best Practices for NativeWind

1. **优先使用 Tailwind 类**：简单、静态的样式（如 `p-4`、`rounded-xl`）
2. **透明度用显式 RN 样式**：纯透明度可用 `opacity`；颜色透明度使用模块级 `StyleSheet` + `rgbaToken(colorTokens.*Rgb, alpha)`
3. **避免条件 className**：使用 `style` 或分状态渲染组件
4. **RGB 颜色变量**：`"111 227 177"` 格式，配合 `rgb(var(--...))`
5. **显式 flex 方向**：始终添加 `flex-row` 或 `flex-col`
6. **移动端背景色**：避免使用极低透明度背景，除非配合 `BlurView`
7. **测试时用真机**：模拟器可能有样式渲染差异
8. **边框色要兜底**：`border-*` token/alpha class 不能单独承担关键视觉，补 `borderColor` / `borderBottomColor` / `borderLeftColor`
