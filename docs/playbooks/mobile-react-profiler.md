# Mobile React Profiler Playbook

Use this when a mobile screen feels slow but network logs do not explain the delay. The goal is to separate route transition cost, screen mount cost, list rendering cost, and passive effect cost with React DevTools profiler evidence.

## When To Use

- Tapping a route feels delayed before the destination screen visibly changes.
- A spinner disappeared, but the interaction still feels blocked.
- Backend/API timing looks fine, yet the mobile UI takes seconds to respond.
- React Native list screens mount many `Text`, `Pressable`, or NativeWind interop nodes.

## Export

- Record with React DevTools Profiler around the exact tap.
- Export the profiling JSON.
- Keep the original app logs for matching timestamps, especially route mount logs and first content-ready logs.

## First Pass

- Check `commitData.length` for commit count.
- Sum `commitData[].duration` to estimate total React render work.
- Sort commits by `duration`.
- Check `effectDuration` and `passiveEffectDuration` separately. Large passive time means effects are delaying the next frame even if render time looks acceptable.
- Look at `timestamp` ordering to match commits to the user action and screen logs.

PowerShell-safe quick summary:

```powershell
node -e "const fs=require('fs'); const p='D:\\Downloads\\profiling-data.json'; const root=JSON.parse(fs.readFileSync(p,'utf8')).dataForRoots[0]; const commits=root.commitData.map((c,i)=>({i,duration:c.duration||0,effect:c.effectDuration||0,passive:c.passiveEffectDuration||0,timestamp:c.timestamp||0,actual:c.fiberActualDurations||[],self:c.fiberSelfDurations||[]})); console.log('commitCount',commits.length); console.log('totalDuration',commits.reduce((a,c)=>a+c.duration,0).toFixed(2)); for (const c of commits.slice().sort((a,b)=>b.duration-a.duration).slice(0,10)) console.log('#'+c.i,'t='+c.timestamp.toFixed(1),'dur='+c.duration.toFixed(2),'effect='+c.effect.toFixed(2),'passive='+c.passive.toFixed(2),'actualItems='+c.actual.length);"
```

## Mapping Fiber IDs

React DevTools exports component names through the `snapshots` and `operations` streams. `snapshots` alone can miss nodes that are added later or removed, so decode `operations` when hot IDs appear as `#12345`.

The useful operation constants are:

- `1`: add node.
- `2`: remove nodes.
- `3`: reorder children.
- `4`: update tree base duration.
- `5`: update errors or warnings.
- `7`: set subtree mode.

In older exports used by React Native, non-root add records are encoded as:

```text
1, id, type, parentID, ownerID, displayNameStringID, keyStringID
```

Root add records have `type === 11` and include root metadata after the type.

## Hotspot Script

Use a temp script when the one-liner gets unwieldy. Do not edit app files for this. Save scripts under `C:\Users\Example\AppData\Local\Temp\opencode` if needed.

The script should:

- Build an `id -> node` map from all snapshots.
- Replay `operations` to capture added and removed nodes.
- Build parent links for component chains.
- Print top commits by `duration`.
- Print top `fiberSelfDurations` and grouped self time by component name.
- Print top `fiberActualDurations` to identify whether the cost is under navigation, route, or a specific screen.

Interpretation rules:

- Large `actual` time under `NavigationContainerInner` or `NativeStackNavigator` usually means a route transition is rendering a large destination subtree. The self-time rows show the real leaf cost.
- Large self time in `CssInterop.Text`, `CssInterop.View`, `CssInterop.Pressable`, `Text`, and `Pressable` means NativeWind/native host node volume is the bottleneck.
- Large repeated self time in a screen component or list item component means state changes are re-rendering visible cells repeatedly.
- Large `Memo(Container2)` or `Memo(PositionView)` points at list virtualization/container work.
- Large `passiveEffectDuration` after the first route commit means effects are doing too much before the UI settles.

## Reading Case Study

The slow `/nav` Continue to Reading issue looked like navigation was delayed, but the profiler showed otherwise:

- 22 commits took about 5.6s total.
- The largest commit was about 953ms.
- Several Reading/list commits were about 380-590ms each.
- `actual` time was under navigation containers, but `self` time was dominated by rich `NativeSentence` token rendering.
- Hot self components were `CssInterop.Text`, `CssInterop.View`, `Text`, `View`, `Pressable`, `CssInterop.Pressable`, `NativeSentence`, and `PressabilityDebugView`.
- The fix was not another spinner. It was reducing first-transition render cost: render only the resume/current sentence as rich, expand nearby rich text after interactions, memoize paragraph/sentence units, and stabilize callbacks.

## Fix Patterns

- Prefer progressive native rendering for reading/list screens.
- Render the resume/current cell first, then enrich nearby cells after `InteractionManager.runAfterInteractions`.
- Keep the first rich token window small.
- Memoize cell components only after stabilizing callback and data props.
- Avoid fresh empty arrays or objects in hot cell props.
- Do not call list position APIs for every visible item or sentence layout.
- Defer analytics and noncritical side effects until after route push.
- Treat route-level `actual` time as a wrapper signal; find leaf `self` time before fixing.

## Verification

- Re-run the exact profiler scenario after changes.
- Compare total commit duration, top commit duration, and grouped self-time by component.
- Confirm the screen log order: route mount and first content paint should happen before enrichment logs.
- Run TypeScript and focused renderer tests after code changes.
