# Large File Maintainability Refactor Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Reduce maintenance risk in the largest hand-written frontend files by extracting cohesive components and small controllers without changing behavior.

**Architecture:** Keep oversized route/screen files as composition roots. Extract whole UI sections and self-contained technical concerns first, while deferring timing-sensitive state-machine refactors until they can be verified independently.

**Tech Stack:** React, React Native, Expo Router, Vite, TypeScript, existing project hooks/components.

---

### Task 1: Source Library UI Extraction

**Files:**

- Modify: `apps/mobile/src/features/sources/screens/SourcesScreen.tsx`
- Create: `apps/mobile/src/features/sources/screens/DiscoverSourceCard.tsx`
- Create: `apps/mobile/src/features/sources/screens/SourceSelectorCard.tsx`
- Create: `apps/mobile/src/features/sources/screens/SourceShelfGrid.tsx`

**Steps:**

- Move cohesive discover-card rendering into `DiscoverSourceCard`.
- Move active source selector/dropdown rendering into `SourceSelectorCard`.
- Move shelf item grid/card rendering into `SourceShelfGrid`.
- Keep query/mutation ownership in `SourcesScreen` and pass compact callbacks/state.

### Task 2: Mobile Reading Toolbar Extraction

**Files:**

- Modify: `apps/mobile/app/reading/[id].tsx`
- Create: `apps/mobile/src/features/reading/native/MobileReadingToolbar.tsx`

**Steps:**

- Move toolbar/chrome JSX into a presentational component.
- Keep restore/progress, lookup, review, and renderer state in the route.

### Task 3: Web Voice UI/TTS Extraction

**Files:**

- Modify: `apps/web/src/components/voice/NegotiationInterface.tsx`
- Create: `apps/web/src/components/voice/useVoiceTtsPlayback.ts`
- Create: `apps/web/src/components/voice/SourceSelectorPanel.tsx`
- Create: `apps/web/src/components/voice/ScaffoldPanel.tsx`

**Steps:**

- Move browser/server TTS lifecycle into `useVoiceTtsPlayback`.
- Move source selection and scaffold panels into presentational components.
- Keep negotiation session transitions in the original component.

### Task 4: Web Reading Lookup Panel Extraction

**Files:**

- Modify: `apps/web/src/components/reading/ReadingMode.tsx`
- Create: `apps/web/src/components/reading/ReadingLookupPanel.tsx`

**Steps:**

- Move desktop/mobile lookup sidebar markup into `ReadingLookupPanel`.
- Keep lookup persistence and word-click behavior in `ReadingMode`.

### Task 5: Verification and Commit

**Files:**

- Modified files from prior tasks.

**Steps:**

- Run targeted TypeScript/package checks available in changed packages.
- Inspect git diff for accidental behavior changes.
- Commit the refactor with a single message.

## Notes

- Do not split files purely by line count.
- Do not move timing-sensitive audio/replay/restore state machines in this pass.
- Do not use a git worktree for this repository.
