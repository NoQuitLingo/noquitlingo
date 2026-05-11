# Web Practice Focus Redesign Design

Status: approved direction for implementation.

## Problem

The current Practice UI has the right backend model and learning loop, but the interface exposes too many system concepts at once. A low-pressure daily practice ritual currently appears as a Practice management center with tabs, quick actions, a recommendation card, a stepper, a coach panel, history controls, settings, restore actions, and continuation choices.

The user-facing promise should be simpler:

```text
Write one sentence. Fix one thing. Done.
```

## Product Principle

Practice should feel small in effort and strong in intelligence. AI value should appear through one timely prompt, one specific correction, one natural version, and one useful next step. It should not appear as a visible command panel or a menu of modes.

## Primary Job

Help the learner produce one small piece of English when energy is low, get one correction they can use, revise once, and feel that the work counts.

## Information Architecture

`/practice` should default to one primary surface:

```text
AppTopNav
Practice
  Today's sentence
  Secondary links: Past practice, Preferences
```

Today remains the default and only primary surface. History and settings remain available, but they should not appear as peer tabs before the user writes.

## First Screen

No active session:

```text
Practice

One sentence is enough today.

Write one sentence about something that happened today.

[Add context, if it helps]
[Start today's sentence]
```

Active session:

```text
Practice

Continue today's sentence.

[Prompt]
[Textarea]
[Fix one thing]
```

The system should choose the easiest useful task by default. Visible quick-action pills are removed from the first screen.

## Interaction Model

States:

- `idle_no_session`: one primary action, optional context disclosure, secondary past practice/preferences links.
- `writing`: prompt, textarea, primary action `Fix one thing`, optional contextual skeleton hint.
- `feedback`: original, positive note, one priority fix, natural version, primary action to revise.
- `revision`: revision textarea, primary action `Finish for today`.
- `complete`: strong confirmation, primary action `Done for today`, secondary `Practice one more`, tertiary `Past practice`.
- `history_restore`: compact memory capsule with one primary action, `Practice from this again`.

## AI Coach

Remove the always-visible coach panel from the default layout. Reintroduce coach behavior only as contextual inline help:

- Before writing: `Show a skeleton`.
- After feedback: `Explain this more`.
- After completion: `Practice one more` or future next-step recommendation.

Desktop can use a right-side guidance rail, but it should be state-aware reassurance, not a command panel.

## History And Preferences

History remains day-based and recoverable. It should be reached through `Past practice`, not a top-level tab. Search/filter controls should not be shown until the backend honors them.

Preferences remain available for feedback language and difficulty, but they should be a compact secondary panel rather than a first-class tab.

## Dashboard Entry

The `/nav` Practice card should expose one primary route:

```text
Today Practice
One sentence is enough.

[Start today's sentence]
Past practice
```

The primary CTA changes by state:

- Not started: `Start today's sentence`.
- Active: `Continue today's sentence`.
- Completed: `View today's practice` or `Practice one more`.

## Copy Direction

- `Soft Start` -> `One sentence is enough.`
- `Choose a gentle start.` -> `Start with today.`
- `Optional check-in` -> `Add context, if it helps.`
- `Get light feedback` -> `Fix one thing.`
- `Minimum Loop` -> `Today's sentence.`
- `Write first, then revise once` -> `Write it once. Make it better once.`
- `Complete today's minimum` -> `Finish for today.`
- Completion: `Done. This counts.`
- `Restore scene` -> `Practice from this again.`

## Non-Goals

- Do not replace the existing token-driven visual language.
- Do not introduce new fonts, palettes, or childlike education styling.
- Do not remove PracticeDay, PracticeSession, PracticeStep, PracticeMemory, or settings models.
- Do not turn Practice into a translator or a fixed-pattern library.
- Do not write Practice content into the existing Review queue.

## Success Criteria

- First paint on `/practice` has one obvious primary action.
- The user can start, write, get one correction, revise, and finish without choosing a mode.
- AI recommendation is presented as the current prompt, not a separate module to inspect.
- Completing the minimum loop feels final and valid.
- History and preferences remain accessible but no longer compete with the main action.
- The `/nav` Practice card offers one best next action instead of three equivalent doors.
