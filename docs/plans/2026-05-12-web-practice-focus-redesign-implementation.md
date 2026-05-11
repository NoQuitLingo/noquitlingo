# Web Practice Focus Redesign Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Refocus Web Practice around one daily sentence loop so the UI has a single obvious next action while preserving the existing Practice backend and history model.

**Architecture:** Keep the current FastAPI Practice API and data model. Change the Web presentation so `/practice` defaults to a focused Today surface, demotes history/settings to secondary panels, merges AI recommendation into the writing card, and simplifies dashboard/complete/restore actions.

**Tech Stack:** React 19, React Router, Tailwind semantic tokens, existing LumoraLingo Web components, Vitest and Testing Library for existing behavior tests.

---

## Constraints

- UI changes do not require TDD first, per user preference.
- Do not use implementation Sub-Agents.
- Do not use git worktrees.
- Commit after each completed task.
- Preserve existing theme tokens, `AppTopNav`, and mature LumoraLingo visual language.
- Do not remove Practice persistence, day history, settings, or AI recommendation/feedback contracts.

## Task 1: Refocus Practice Shell And Nav Entry

**Files:**
- Modify: `apps/web/src/views/practice/PracticeView.tsx`
- Modify: `apps/web/src/views/practice/PracticeToday.tsx`
- Modify: `apps/web/src/views/NavDashboard.tsx`
- Update tests as needed under `apps/web/src/views/practice/` and `apps/web/src/views/NavDashboard.behavior.test.tsx`

**Steps:**

1. Remove the default peer tab bar from `/practice`.
2. Keep Today as the default primary view.
3. Add quiet secondary actions for `Past practice` and `Preferences`.
4. Preserve URL support for `?tab=history`, `?tab=settings`, and `?session_id=...`.
5. Remove first-screen quick action pills from `PracticeToday`.
6. Change `/nav` Practice card to one primary state-aware CTA and one secondary Past practice link.
7. Run focused Web behavior/API tests.
8. Commit with message `feat: refocus practice entry points`.

## Task 2: Merge Recommendation Into The Writing Loop

**Files:**
- Modify: `apps/web/src/views/practice/PracticeToday.tsx`
- Modify: `apps/web/src/views/practice/PracticeStepper.tsx`
- Update tests as needed under `apps/web/src/views/practice/`

**Steps:**

1. Start the default recommendation from one primary `Start today's sentence` action.
2. Collapse `Recommended Task` into the writing card.
3. Pass recommendation goal/reason/prompt into the stepper.
4. Rename labels around the loop to `Today's sentence`, `Fix one thing`, and `Finish for today`.
5. Add optional inline contextual help affordance only if it does not create a second control panel.
6. Run focused Practice tests and Web typecheck.
7. Commit with message `feat: focus practice writing loop`.

## Task 3: Simplify Completion, History, Restore, And Preferences

**Files:**
- Modify: `apps/web/src/views/practice/PracticeStepper.tsx`
- Modify: `apps/web/src/views/practice/PracticeHistoryTimeline.tsx`
- Modify: `apps/web/src/views/practice/PracticeSessionRestore.tsx`
- Modify: `apps/web/src/views/practice/PracticeSettingsPanel.tsx`
- Update tests as needed under `apps/web/src/views/practice/`

**Steps:**

1. Replace four completion buttons with primary `Done for today`, secondary `Practice one more`, and tertiary `Past practice` if useful.
2. Remove or hide nonfunctional History search/filter controls until backend support exists.
3. Rename restore actions to `Practice from this again` and reduce restore branching.
4. Make preferences copy compact and secondary.
5. Run focused Practice behavior tests, Web typecheck, and Web lint.
6. Commit with message `feat: simplify practice secondary surfaces`.

## Task 4: Final Verification

**Files:**
- No code changes expected unless verification fails.

**Steps:**

1. Run `pnpm --filter @lumoralingo/web test -- src/views/practice/practiceApi.test.ts src/views/practice/PracticeSettingsPanel.test.tsx`.
2. Run `pnpm --filter @lumoralingo/web test:ui -- src/views/practice/PracticeView.behavior.test.tsx src/views/practice/PracticeLoop.behavior.test.tsx src/views/practice/PracticeHistoryTimeline.behavior.test.tsx src/views/NavDashboard.behavior.test.tsx`.
3. Run `pnpm --filter @lumoralingo/web typecheck`.
4. Run `pnpm --filter @lumoralingo/web lint`.
5. If the work touched backend or shared contracts unexpectedly, run the relevant backend tests.
6. Report results and leave unrelated mobile reading worktree changes untouched.
