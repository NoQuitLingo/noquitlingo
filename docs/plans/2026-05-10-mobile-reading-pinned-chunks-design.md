# Mobile Reading Pinned Chunks Design

## Goal

Validate a benchmark-only mobile Reading rendering mode where chunks enter the list already styled with highlights and collocation underlines, then remain mounted, so loading boundaries do not retroactively hydrate visible or earlier paragraphs.

## Problem

Current mobile Reading can render a paragraph first as lightweight/plain text, then later re-render it with token spans, highlights, and collocation underlines after collocation data arrives or scrolling settles. Manual testing shows this causes three linked symptoms:

- At loading boundaries, scrolling can jump back upward as earlier content changes height or offset.
- Paragraphs visibly jump while underline/highlight styling appears seconds later.
- Post-scroll lookup taps still feel delayed because JS work and style hydration compete with touch handling.

The previous mitigation reduced some late hydration near the viewport, but it still preserves a dynamic path where content can become styled after it first appears.

## Proposed Experiment

Add a `/reading-benchmark` mode named `Pinned Chunks`.

In this mode, content is appended to the list in chunk batches. A chunk is only appended after its display data is ready, including:

- sentence token spans
- study word and phrase highlights
- collocation underline metadata
- lookup text mappings

Once appended, a chunk remains rendered as styled/tokenized content. It must not downgrade to lightweight/plain rendering, and it should stay mounted as the user scrolls downward.

## Scope

This is benchmark-only at first. It should not replace production Reading until ADB evidence shows it reduces jump-back and paragraph jumping without unacceptable runtime cost.

## Architecture

Create a small pinned benchmark renderer under `apps/mobile/src/features/reading/benchmark/` instead of modifying the production renderer directly.

The pinned renderer can reuse:

- `normalizeArticleNodes`
- `NativeParagraphBlock`
- existing fixture data and collocation store
- existing benchmark event/report shapes

It should avoid FlatList virtualization for the experiment and use a scroll container that appends prepared chunks. This intentionally trades memory for stability, matching the experiment goal.

## Data Flow

1. Build normalized article nodes from benchmark fixture data.
2. Split nodes into chunk groups by contiguous nodes or paragraph count.
3. Before appending each chunk, ensure collocation data is synchronously available from the fixture-backed benchmark store.
4. Append chunk to the mounted list.
5. Emit benchmark events for chunk preparation, append, layout, tap delivery, and runtime heartbeat.
6. For resume mode, prepare all chunks before and around the target sentence first, then execute the jump/scroll target.

## Expected Benefits

- No two-stage plain-to-rich transition for visible content.
- No delayed underline/highlight appearance after a paragraph is already shown.
- Less chance of visible content being pushed by earlier hydration.
- Taps should have stable token targets immediately after a chunk appears.

## Expected Costs

- Higher memory usage because already appended chunks remain mounted.
- Higher per-chunk append cost because tokenized/styled content is ready before display.
- Potentially worse long-article performance if too many chunks are kept mounted without guardrails.

## Guardrails

- Keep the experiment behind benchmark UI only: `Pinned Chunks`.
- Preserve existing benchmark modes and log labels.
- Do not use `adb exec-out screencap -p > ...` in validation.
- If emulator/dev-client gets stuck loading, close app, fully close emulator, restart emulator, then reopen app.
- Keep production Reading behavior unchanged until benchmark evidence supports integration.

## Success Criteria

- `Pinned Chunks` emits benchmark summaries without parse errors.
- Chunk output has highlights/collocation underlines immediately when mounted.
- ADB capture should reduce or eliminate layout-shift evidence at loading boundaries.
- Taps on mounted styled tokens produce `tap commit`, `lookup-handler-start`, and `lookup-handler-end` without requiring later hydration.
- Focused benchmark/native tests and mobile typecheck pass.

## Open Questions

- What chunk size best balances stability and JS cost?
- Should pinned chunks use `ScrollView` for the experiment, or a FlatList configured to effectively retain all appended items?
- How much memory growth is acceptable for realistic article lengths?
