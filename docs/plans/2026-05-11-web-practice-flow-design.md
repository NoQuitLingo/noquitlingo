# Web Practice Flow Design

Status: approved design for implementation planning.

## Goal

Add a Web practice flow that helps the user start English output practice with low pressure, complete a real feedback loop, continue practicing when motivated, and review past practice by day. The flow should support daily sentence output now and later accept reading, Podcast, weak-point, and review-derived context without redesigning the experience.

## Current Context

The Web app already has strong learning surfaces: `/nav`, `/reading`, `/sentence-study`, `/player/:sourceType/:contentId`, `/review`, `/weak-points`, and `/performance`. Practice should plug into this ecosystem instead of becoming a separate product.

Existing relevant patterns:

- `/nav` owns the top-level learning dashboard and should expose a light entry point.
- `AppTopNav` is the consistent top-level navigation shell.
- Review and weak-points already capture learning friction, but Practice should not write into the current Review queue in the first version.
- Web visual style is token-driven through `bg-bg-base`, `bg-bg-surface`, `bg-bg-elevated`, `border-border`, `text-text-*`, and `accent-primary`.

## Non-Goals

- Do not build a fixed sentence pattern or variant library in the first version.
- Do not make Practice a translator. The user should produce English first when possible.
- Do not write Practice suggestions into the current Review queue yet.
- Do not add a separate visual design language, new font system, or playful child-learning style.
- Do not overbuild history with a complex analytics dashboard or table filters.
- Do not require voice input in the first version; reserve the data model for future spoken practice.

## Design Principles

Practice should follow one unified loop:

```text
light start -> AI recommends task -> user outputs -> light feedback -> user revises -> optional extension -> summary -> user feedback -> next recommendation
```

The product should make stopping feel valid and continuing feel easy. Completing the minimum loop should count as success. Continuing should expand the same session rather than starting a new mental model.

AI owns recommendation and task generation. The system owns context assembly, persistence, recovery, memory extraction, and behavioral guardrails.

## Information Architecture

Add a full Practice route:

```text
/practice
/practice?session_id=...
```

Add a lightweight `/nav` entry:

```text
Today Practice
status: not started / in progress / completed
startup sentence
quick actions
```

`/practice` has three primary areas:

- `Today`: the current daily practice surface.
- `History`: day-grouped timeline with recoverable session snapshots.
- `Settings`: practice-specific shortcuts that mirror full settings defaults.

Do not add a separate `Insights` tab in the first version. Cross-session memory should appear inside Today recommendations and History day summaries.

## Today Flow

The first screen starts softly:

```text
You can write one sentence about today, tell me what you want to practice, describe something near you, or ask me to choose the easiest task.
```

Quick actions should be simple entry points into the same loop:

- `1 minute start`
- `AI choose for me`
- `Write one sentence about today`
- `Practice a sentence`
- `Describe something nearby`

The user can also type a short check-in. The check-in may be Chinese or English. It becomes part of the AI context.

After startup, the backend asks AI for a structured recommendation. The recommendation includes a goal, why it fits now, a starter prompt, expected user action, difficulty, and next-step policy.

## Practice Loop

The default minimum loop has three steps:

```text
write one English output -> get light feedback -> revise once
```

After the revision, the UI should explicitly validate completion:

```text
You've completed today's practice. You can stop here.
```

Then it offers optional continuations:

- `Practice one more variation`
- `Try another ability`
- `End and reflect`
- `Deep analysis`

If the user continues, AI decides the next move from context. It may choose a variant, a question-form practice, a paraphrase, journaling, a scene description, a reason-expansion exercise, or another output task. The system does not maintain a fixed variant library.

## AI Coach Guardrails

The AI coach should be available as a side panel on desktop and a lower/collapsible panel on mobile. It should not replace the stepper.

Allowed coach actions:

- `Help me build a skeleton`: give keywords, chunks, and partial frames, not a complete answer.
- `Ask me a follow-up`: prompt the user to produce more English.
- `Deep analysis`: expand feedback only when requested.
- `Alternative expressions`: show natural variants after the user has attempted output.
- `Recommend next`: suggest what to practice next.

Default feedback should be light:

```text
positive note
one priority fix
one more natural version
revision prompt
```

Feedback language should be configurable:

- Chinese support.
- English immersion.
- Mixed Chinese and English.

Default: mixed.

## Daily Session Model

Practice is managed by day, not by isolated fragments.

Conceptual entities:

```text
PracticeDay
PracticeSession
PracticeStep
PracticeMemory
PracticeSettings
```

`PracticeDay` is the local-date container. It stores date, timezone, status, daily summary, memory summary, session count, and total practice time.

`PracticeSession` is a recoverable practice scene. A day can contain multiple sessions: morning quick start, evening continuation, optional reflection, and future Podcast or reading output.

`PracticeStep` stores the ordered loop events: check-in, AI task, user output, AI feedback, revision, variation, summary, and feedback.

`PracticeMemory` stores compressed cross-session learning memory, not raw conversation history.

## Cross-Session Memory

At session completion, the system should extract reusable memory candidates. Examples:

- Recurring issue: user often omits a complete reason after `because`.
- Useful pattern: user found skeleton hints helpful.
- Preference: user prefers low-pressure, short tasks.
- Topic: recent practice often mentions sleep, work fatigue, shows, or home objects.
- Strength: user improved ongoing-state expressions in revisions.
- Suggested review: worth revisiting a specific expression later.

AI context should be layered and bounded:

```text
current check-in or quick action
current PracticeDay summary
current session steps
recent session summaries
active PracticeMemory records
PracticeSettings
future sources: reading, Podcast, weak points, lookup history
```

The frontend should not send raw long history directly to AI. The backend composes context and keeps prompts bounded.

## History Timeline

History should be a day-grouped timeline that supports quick review and scene recovery.

Primary questions it must answer:

```text
What did I practice?
How did I express it?
Can I continue from there?
```

Top controls stay minimal:

- Search.
- `All`.
- `Useful`.
- `Needs practice`.
- `Continued`.

Do not add advanced multi-condition filters in the first version.

Timeline grouping:

```text
Today · 3 sessions · 18 min
Main practice: reasons, ongoing states, follow-up questions
AI memory: skeleton hints worked well today
```

Each session card should show enough information for scroll-based review without requiring expansion:

```text
time · duration · difficulty
practice goal
user original sentence, 1-2 lines
revised sentence, 1-2 lines
AI light feedback, 1-2 lines
skills practiced, 2-4 tags
user feedback labels
actions: Restore scene / Continue variation
```

Desktop should fit about two or three session cards per screen. Mobile should fit about one useful card per screen. Long content can be clamped, but goal, original output, revised output, and feedback should not all be hidden behind expansion.

`Restore scene` opens `/practice?session_id=...` with the saved session snapshot. The restored scene is not just read-only. It can continue the same task, generate a new variation from that session, re-summarize, or update usefulness feedback.

`Continue variation` uses that session as primary AI context and creates a continuation session under the current day.

## Styling And Layout Constraints

Practice must fit the existing LumoraLingo Web design.

Use:

- Existing `AppTopNav`.
- Existing theme tokens and semantic colors.
- Existing rounded card, subtle border, and soft elevation language from `/nav` and `/review`.
- Existing Lucide icon family.
- Existing responsive conventions for full-screen pages.

Avoid:

- New fonts.
- New global palettes.
- Emoji UI icons.
- Toy-like education styling.
- Dense enterprise dashboard tables.

Desktop layout:

```text
main stepper / timeline content + right AI coach panel
```

Mobile layout:

```text
single-column cards + collapsible or bottom AI coach panel
```

The interaction should feel gentle because of copy, pacing, and completion states, not because of a separate visual style.

## API Shape

First-version API surface should be small and explicit:

```text
GET  /api/practice/today
POST /api/practice/sessions/recommend
POST /api/practice/sessions
GET  /api/practice/days
GET  /api/practice/days/{day_id}
GET  /api/practice/sessions/{session_id}
POST /api/practice/sessions/{session_id}/steps
POST /api/practice/sessions/{session_id}/complete
POST /api/practice/sessions/{session_id}/feedback
POST /api/practice/sessions/{session_id}/continue
GET  /api/practice/memories
GET  /api/practice/settings
PUT  /api/practice/settings
```

The exact implementation may consolidate endpoints if it keeps the same boundaries:

- Today bootstrap.
- Session recommendation.
- Session snapshot read.
- Step append.
- Completion and memory extraction.
- User feedback.
- Day timeline read.
- Settings read/write.

## AI Output Contracts

Recommendation response:

```text
goal
why_this_task
starter_prompt
expected_user_action
difficulty
feedback_style
next_step_policy
```

Feedback response:

```text
positive_note
one_priority_fix
natural_version
revision_prompt
optional_deep_dive
suggested_memory_candidates
```

Completion response:

```text
session_summary
skills_practiced
usable_expressions
suggested_review_points
next_recommendation
memory_candidates
```

`suggested_review_points` are saved inside Practice only. They do not mutate the current Review queue.

## Error Handling And Fallbacks

If AI recommendation fails, show a local fallback task that preserves the loop:

```text
Write one sentence about something that happened today.
```

If AI feedback fails, preserve the user output and offer retry. The session should remain recoverable.

If memory extraction fails, complete the session without blocking the user. Memory extraction can be retried later or skipped.

If history loading fails, keep Today usable and show a scoped retry in History.

## Success Criteria

The first version is successful when:

- `/nav` exposes a low-pressure Practice entry.
- `/practice` supports the minimum loop: output, light feedback, revision, completion.
- The user can continue into AI-selected variations without choosing from a module library.
- Practice records are grouped by local day.
- History timeline cards are useful while scrolling and can restore the original session scene.
- Session completion extracts cross-session memory for future recommendations.
- Practice suggestions do not write into the current Review queue.
- The UI visually matches the current Web app's token, card, navigation, and responsive style.
