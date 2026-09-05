# Mobile React Profiler Playbook

Use this when a mobile screen feels slow but network logs do not explain the delay. The goal is to separate route transition cost, screen mount cost, list rendering cost, and passive effect cost with React DevTools profiler evidence.

## When To Use

- Tapping a route feels delayed before the destination screen visibly changes.
- A spinner disappeared, but the interaction still feels blocked.
- Backend/API timing looks fine, yet the mobile UI takes seconds to respond.
- React Native list screens mount many `Text`, `Pressable`, or NativeWind interop nodes.

## Painted Latency Contract

Accept user-visible latency from painted pixels, not Router, store, service, or native-player state alone. Align one screen-recording timeline with touch, route/store, service-command, native playback, and audio-output events. Track the first changed frame, first usable screen, critical controls, settled status, and close frame as separate milestones.

| Observation                                              | Primary suspect                                            |
| -------------------------------------------------------- | ---------------------------------------------------------- |
| Route/store is fast but first usable frame is late       | React work, JS starvation, or native main-thread work      |
| First frame is fast but the native start command is late | Pre-start awaits, queue/source preparation, or persistence |
| Native playback is ready but UI status is late           | Event delivery, state projection, or React commit backlog  |
| Store reset is fast but dismissal is late                | Broad synchronous subscriber fan-out                       |

Use one profiled run to attribute cost and a minimally instrumented clean run for acceptance. Keep the scenario and cache state identical. During the measured window, avoid accessibility polling, screenshots/UI dumps, debugger evaluations, and method monkey-patching because they can distort or change the path. Export traces before reload or cleanup, and do not infer audio onset from a screen recording without a verified audio track.

## Interaction Stall SOP

Use this sequence when a tap, toolbar action, or row interaction appears to be ignored during mount, restore, scrolling, or incremental loading.

1. Freeze the scenario before measuring. Use the same device, build type, account, content, entry path, starting position, and gesture. A synthetic benchmark can isolate a mechanism, but the real product path remains the acceptance scenario.
2. Mark the interaction boundary. Capture `press-in`, `press-out` or cancellation, business-handler start/end, and the first visible committed state. Include drag, momentum, movement, and cancellation reason when a scroll container is involved.
3. Add a low-frequency JS heartbeat only long enough to detect event-loop starvation. A heartbeat gap proves that JS could not run; it does not identify the code responsible.
4. Correlate the same time window across React commits, CPU samples, JS logs, and Android frame stats. Do not optimize from a single signal.
5. Analyze the work as `unit cost x invalidation count x batch size`. Check expensive per-row work, unnecessary rerenders, and unexpectedly large list/chunk mounts separately.
6. Convert the identified mechanism into a structural regression test, then rerun the unchanged product scenario. Remove temporary routes, profilers, heartbeat timers, and verbose event logs before finishing.

### Evidence Interpretation

| Signal                             | What it establishes                                                       | What it does not establish                                                        |
| ---------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Network request timing             | Whether data delivery is late                                             | Whether delivered data causes expensive render work                               |
| Touch phase and handler timestamps | Whether the event reached JS, was cancelled, or waited before the handler | Why the JS thread was unavailable                                                 |
| JS heartbeat gap                   | Event-loop starvation during that interval                                | Whether React, parsing, logging, or other synchronous JS caused it                |
| React commit duration              | Render/commit work attributable to a React update                         | All synchronous JS outside React                                                  |
| CPU self time and caller stack     | The hot function or native operation consuming CPU                        | User-visible wall-clock delay by itself; sampled/cumulative time is not wall time |
| `dumpsys gfxinfo`                  | Device-visible frame impact and jank                                      | The React component or JavaScript function responsible                            |

Interpret touch evidence before changing gesture code:

- No `press-in` plus an overlapping heartbeat gap points to JS starvation, not automatically a broken `Pressable`.
- A healthy heartbeat with no touch phase points instead to hit testing, overlays, responder ownership, or native gesture arbitration.
- `press-in` followed by an explicit drag, movement, duration, or momentum cancellation is a delivered gesture that was intentionally rejected.
- A fast handler after a long pre-handler delay means the handler is not the primary bottleneck.

### Work Multiplication Model

For long lists and rich text, total synchronous work is usually multiplicative:

```text
total work ~= cost per row or sentence x number of invalidations x rows or chunks mounted per update
```

- Unit cost includes tokenization, normalization, regex or parser construction, style interop, and host-node creation.
- Invalidation count includes fresh arrays/sets/objects, unstable callbacks, broad store versions, and parent state that refreshes unchanged rows.
- Batch size includes list render parameters, restore windows, prefetch windows, and recursive chunk append behavior.

Reducing only one factor can hide the next one. After removing a CPU hotspot, profile again and verify that invalidation fan-out and batch size are still bounded.

### Incremental Rendering Guardrails

- Treat `requested`, `scheduled`, `committed`, and `visible` as separate phases. A ref advanced before React commits is speculative state.
- Allow at most one append or hydration batch in flight. Clear the gate after commit and reset it when the content generation changes. `startTransition`, `requestAnimationFrame`, and timers change scheduling; they do not provide backpressure.
- Record request, commit-effect, and content-size timestamps so a delayed render is not mistaken for network loading.
- Test both sides of the invariant: callback storms cannot queue another batch, and loading resumes after the first batch commits.
- Optimize leaf-heavy token nodes before layout shells. Wrappers around `onLayout`, anchor restoration, or scroll compensation can affect behavior even when they appear styling-only.

### Valid Before/After Runs

- Keep source, resume anchor, initial visible range, full input data, device/build, and gesture sequence identical. If mounted batch size is the variable under test, record its change and prove that all remaining content is still reachable; virtualization is not permission to truncate data or remove lookup/accessibility behavior.
- Run Metro from the implementation checkout. After a full reload, verify a runtime marker or live fiber before measuring structural/Babel changes.
- Assert the foreground route and scenario-owned ready controls before capture. A successful deep link or a retained inactive route in the component tree is insufficient. See [Foreground And Automation Pitfalls](mobile-cdp-adb-debugging.md#foreground-and-automation-pitfalls).
- Add a positive completion assertion: the selected row/date changed, the expected new range rendered, or every fixture operation completed. Zero commits on the wrong screen is a failed preflight, not a speedup. Zero commits during an intentional idle window establishes only the absence of React updates in that window, not zero CPU, battery use or leaks.
- Record Android thermal status before and after each run (`adb -s <device> shell dumpsys thermalservice`). Keep before/after thermal conditions comparable; exclude throttled or state-changing captures, retain the reason, cool the test app and repeat. Do not silently tune device settings to improve the candidate.
- Use repeated runs, normally at least two per state, and retain each raw sample. Separate cold preparation/mounting, warm updates, reopening, scrolling and range changes; one improvement does not establish the others.
- Finish preflight before starting profilers, avoid screenshots/UI dumps/debug evaluations during capture, and stop immediately after the interaction.
- Compare commit distributions, mount counts, heartbeat stalls, and longest native stalls. A smaller first batch can reduce the longest interruption while the viewport fills later; do not rename that metric page-ready time. Sparse native frame populations and different capture durations make jank percentages/p99 weak evidence. Request/concurrency counts do not by themselves establish FPS or battery savings.

### Regression Strategy

- Prefer structural invariants over wall-clock unit-test thresholds. CI timing is noisy and does not reproduce device scheduling.
- Assert that expensive immutable machinery is compiled or created outside hot loops.
- Assert stable output identity when an immutable source and filtering options are unchanged.
- Model stale or out-of-order layout and scroll events explicitly; verify they cannot trigger recursive loading.
- Assert a bounded amount of work per scheduler turn, gesture, or viewport-fill decision.
- Keep real-device before/after measurements for acceptance, using the same semantic ready condition and interaction path.

Use the concrete [Performance Regression Contracts](frontend-mobile-testing.md#performance-regression-contracts) for cache, list, query and polling tests. Protect both bounded work and the behavior that work serves.

### Safe Diagnostic Fixtures

- Exercise the actual production component/hook/helper with a controlled input boundary; do not benchmark a rewritten imitation. Install the boundary before the run, never swap methods during a measured interaction.
- Keep synthetic source IDs and responses isolated from real transport, persistence and provider commands. Do not start paid jobs merely to benchmark status scheduling.
- Unmounting a fixture may leave module-level polling owners and derived activity tasks alive. Stop/reset them while the fake transport is still installed, or fully reload the JS runtime before restoring real transport. Verify that no fixture-owned tasks, timers or probe globals survive.
- Archive temporary routes/probes, then remove them before the complete matching gate. Do not run that gate concurrently with restoring a diagnostic route: route/i18n guards must inspect the final product tree. Use the documented development account when required; do not weaken auth guards for a benchmark.
- Export traces before reload, stop all owned profiler sessions/heartbeat timers, and restore any changed app preferences, OS font scale or device settings. Leave playback and navigation in a known state. Ordinary Reading/playback checks can persist study time or progress even without an explicit mutation button; record those effects instead of calling the entire run read-only.

### Local Experiment Records

Keep device-specific runs under `.local/benchmarks/runs/<suite>/<run-id>/` and add them to `.local/benchmarks/index.json`. A useful run keeps `run.json`, machine-readable `metrics.json`, and a short `report.md`; raw profiler or log artifacts are optional.

- Record the exact scenario, environment, code refs, tool source for each metric, and known limitations. Use a stable device/account alias rather than a serial or credentials.
- An uncommitted candidate must say so and retain a scoped patch plus any new helper/test files; `git diff` alone omits untracked files. After committing, record the matching candidate ref. Keep replay fixtures/scripts discoverable and SHA-256 manifests when artifact integrity matters.
- Retain rejected captures and failed preflights separately, with their exclusion reasons. A reused baseline must match scenario, build, fixture and cache identity; do not silently reuse a nearby but different run.
- Separate raw measurements from derived ratios and label cumulative CPU time distinctly from wall-clock latency.
- Redact device serials, account data, headers, cookies, tokens, and private network details.
- Do not overwrite old runs when code or inputs change. Create a new run ID.
- Keep reusable rules in this playbook. Narrative audits, one-off timelines and verification reports belong in `docs/local/<initiative>/`; raw traces, replay scripts and machine-readable runs stay in `.local/benchmarks/`.
- Both locations are ignored. Attach sanitized evidence needed for a PR or release decision to that review or tracker item; do not use `docs/plans/` as a default benchmark-report archive or make shared guidance depend on local evidence.

Use [Mobile CDP And ADB Debugging](mobile-cdp-adb-debugging.md) for touch automation, logcat, UI state, and native frame evidence. See [documentation placement](../README.md#choosing-where-a-document-belongs) when promoting a finding into maintained guidance.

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

Use a temp script when the one-liner gets unwieldy. Do not edit app files for this. Save scripts under `$env:TEMP\lumoralingo` if needed.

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

- Render critical controls with the first usable frame; do not hide them behind `InteractionManager`, settled-state gates, or safety timers.
- Keep high-frequency progress and playback subscriptions in the smallest leaf component; rich list rows must not subscribe to global ticks.
- Commit local visible feedback before broad store resets or noncritical persistence, while guarding deferred cleanup against a newer action.
- Navigate before nonessential async preparation and keep the native startup critical path minimal.
- Prefer progressive native rendering for reading/list screens.
- Render the resume/current cell first, then enrich nearby cells in bounded batches after interaction settles; the scheduling primitive does not enforce the budget.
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
