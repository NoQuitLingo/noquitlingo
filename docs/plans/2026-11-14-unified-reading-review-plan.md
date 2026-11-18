# Unified Reading Review Plan

- **Status:** Implemented and deployed as `v0.6.70` with Runtime `2.4.4` and schema `c752d9e3ba14`. The matching Android APK is installed. The approved five-entry cleanup preserved original history, leaving 607 targets / 697 origins (606 canonical targets, one approved unresolved target). Focused physical-phone acceptance and live persistence verification passed; see the closeout below. Earlier qualification notes describe the intermediate evidence, not pending deployment work.
- **Recovery scope (owner revised):** This is a single-owner production environment. Do not back up files already uploaded to S3 or require independent S3 disaster recovery for this cutover. Retain a verified fresh SQL backup, prior release and isolated migration/SQL-restore proof; preserve S3 objects and protect affected local-only data proportionately. Recalculate storage for this smaller scope rather than carrying forward the former complete-content budget. This does not authorize deleting data, forging complete-backup evidence, bypassing recovery markers, or claiming full offline content recovery.
- **Execution:** The owner has authorized all remaining work without further resume prompts. Continue safe independent work across handoffs; do not turn checkpoint creation into a pause or bypass unmet recovery prerequisites.
- **Date:** 2026-11-14.
- **Code baseline:** `74f107fe7`.
- **Platforms:** Mobile, Web, and Desktop through its Web interface and local backend.
- **Planning scope:** Reading only. Podcasts, ordinary Sentence Study, and ordinary Reading retain their existing purposes.

## 1. Product direction

> The article provides context. Events estimate how much help was needed. One grading rule produces the result. FSRS decides when to review again.

Keep one Reading tab and one canonical article/chapter reader. Words, collocations, and sentences are **review targets**, not separate user-facing modes. A sentence target changes the highlighted region and exposes its explanation icon; it does not open another review surface.

The previous [workspace plan](2026-11-13-review-workspace-refactor-plan.md) deliberately merged navigation while keeping Sentence and Article grading separate. This plan replaces that grading boundary for the new unified Reading flow. Its browsing, source identity, pagination, canonical reader, return restoration, and Podcast contracts remain in force.

### Confirmed direction and release context

The product is **not released**, even though a production environment holds real learning data. Make one coordinated refactor and one careful data migration. Do not build legacy-client support, parallel grading protocols, or a staged account-by-account rollout.

The full article reader, context-specific targets, target-scoped evidence, the shared help-based grading rule, and existing FSRS are approved. **Continue** saves only the highlighted target and then focuses the next target in the same reader. Preserve and migrate as much genuine learning history and scheduling state as the records support; do not reset state by default.

### Non-goals

- No new Sentence/Article tabs, type filters, rating forms, or parallel reader.
- No new FSRS algorithm, automatic Easy grade, or LLM-based difficulty classifier.
- No grading from PostHog, analytics delivery, raw click counts, elapsed reading time, or language preference.
- No automatic enrollment or successful review merely from opening, scrolling, or finishing an article.
- No additional whole-article comprehension grade in V1. The article is the context and agenda; its saved targets receive results.
- No import, modification, or publication of the untracked prototype HTML or embedded content.

## 2. One visible flow

```mermaid
flowchart TD
    A[Open article] --> B[Focus a word, phrase or sentence]
    B --> C[Read in context and record help used]
    C --> D{Complete this target?}
    D -- No or skip --> P[Keep it pending]
    D -- Yes --> E[One shared grading rule]
    E --> F[One estimated result for this target]
    F --> G[FSRS uses result and target history]
    G --> H[Set next review date]
    F --> I{More due targets in scope?}
    I -- Yes --> B
    I -- No --> J[Review finished]
    J --> K[Return to list]
```

- Reuse the existing reader, source index, chapter drawer, contextual lookup, and sentence help.
- Show the active target with a span or whole-sentence highlight. Reuse the sentence explanation icon rather than adding a mode selector.
- Keep the **full article visible and freely readable**. Target-level grading does not mean flashcards, isolated excerpts, or a fixed 10–20-target round limit.
- Use one common **Continue** action to complete only the highlighted target and focus the next eligible target in the same reader. At the end of the selected scope, show the finished state and a return action; never grade skipped or unseen targets in bulk. Continue is a completion acknowledgment, not a self-rating.
- Keep target navigation distinct from completion. Arrow navigation, selecting another drawer row, and scrolling do not submit a result. A skipped target stays pending.
- Keep Back in the header. Leaving preserves accepted results and unfinished evidence; it does not mark the remaining targets successful.
- Not-due targets remain readable without answer controls. Distinguish that state from a finished review; do not replace both with an unexplained Back footer.
- Move lookup counts to history/details. They are not a separate completion workflow or a quota.
- A chapter entry stays within that chapter. The toolbar Review action keeps its existing broader source/query scope. Search does not remove the rest of the canonical text.
- Retain one reader while changing targets within a chapter. Do not add a full-screen loading transition for each target or undo the existing filter/scroll continuity fixes.

## 3. What receives a result

### Current limitation

A Sentence item owns one schedule even when it projects several word/phrase entries. A Reading item owns one schedule for several historical lookup targets. Therefore, changing the footer alone cannot provide honest per-target scheduling.

### Proposed V1 model

| Record             | Responsibility                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Review target      | Account-owned word, phrase, or sentence in an exact canonical sentence context; owns one schedule and a stable opaque ID. |
| Enrollment link    | Connects the target to its Sentence/Reading origins without duplicating the target or its grade.                          |
| Target attempt     | One admitted review of that target and due cycle, with pinned material, policy version, and resumable state.              |
| Help evidence      | Immutable, deduplicated facts about assistance admitted for that attempt.                                                 |
| Completion receipt | The one accepted result, FSRS transition, and exact replayable response.                                                  |

Identity rules:

1. Start context-scoped: account + canonical Unit/sentence identity + target kind + canonical lexical key or whole-sentence identity. Do not globally merge equal words from unrelated sentences or books.
2. Use the existing lexical normalization for words/phrases. A sentence is an explicit kind, not a long lexical lookup.
3. Equal lexical targets in the same sentence can share one target even if they have multiple visual occurrences or legacy origins. Occurrence/span data locates the highlight; it must not manufacture extra grades.
4. Revision is an attempt/material validity check, not a reason to invent a new learning identity. Keep the target ID through proven locator changes.
5. Reuse canonical alias and exact locator migration. Ambiguous/missing locations remain recoverable and pending; never guess a new sentence index.
6. A word, its containing phrase, and the whole sentence are distinct targets. Help for one does not automatically fail all overlapping targets.
7. Review results do not automatically change global Mark Known/mastery state. Reuse the existing Known and source-admission rules when selecting eligible targets.

## 4. One grading rule

Introduce one deterministic server-owned mapper, proposed version `reading-target-help-v1`. The same mapper serves word, phrase, and sentence targets. Client UI records evidence, never a rating or a due date.

| Completed attempt evidence                                                                      | V1 result                            |
| ----------------------------------------------------------------------------------------------- | ------------------------------------ |
| Explicitly reviewed with no admitted assistance                                                 | Good                                 |
| Limited hint or general assistance, without a full-answer reveal or unresolved flag             | Hard                                 |
| Full target meaning/translation was revealed, or the learner explicitly remained unclear        | Again                                |
| Not admitted, not completed, skipped, interrupted, or missing required evidence acknowledgments | No new grade; preserve pending state |

- No automatic Easy in V1. No clicks alone are insufficient evidence of exceptional recall.
- Use the strongest qualified assistance in the attempt, not a click threshold. Closing help or later saying “understood” does not erase a full reveal.
- Completing after help means the review attempt is finished, not that unaided recall succeeded.
- This is an **assistance-based estimate**, not proof of knowledge or a calibrated learning-science claim. Store the mapper version and bounded reason with the result.
- FSRS remains responsible for the next date using this result and that target's scheduling state. Do not hard-code new intervals in the UI.

### Event rules

| Interaction                                                               | Evidence policy                                                                                                                                                        |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Select/jump/scroll/open an empty panel/play pronunciation/change language | Neutral by itself.                                                                                                                                                     |
| Request help, but no content becomes available for display                | Request/failure only; not a reveal.                                                                                                                                    |
| Release a limited target hint for display                                 | Record hint assistance.                                                                                                                                                |
| Release a definition/full meaning/translation of the active target        | Record full-answer exposure.                                                                                                                                           |
| Ask a free-text follow-up                                                 | Keep a bounded help fact; do not judge difficulty from question text, count, or language. A displayed unclassified reply prevents Good but does not alone imply Again. |
| Choose an explicit “still unclear” action                                 | Record unresolved assistance for this target.                                                                                                                          |
| Help about another sentence or target                                     | Do not grade the active target. Attribute only to an admitted attempt for the actual target, otherwise no scheduling effect.                                           |

Help severity is relative to **what it reveals about the target**, not the panel label. A vocabulary hint for a sentence may be limited help; showing the definition of the word being tested reveals that word's answer. The existing four sentence stages provide useful delivery boundaries, but stage numbers alone are not universal severity scores.

For cached, offline, and streamed help, make the exposure fact durable before releasing the first assistance content to the current view. Record one exposure per logical response, not per chunk. This is a conservative display-admission fact, not proof that the learner perceived every word. Failure before release stays neutral; cancellation after release retains the admitted assistance. An unresolved/failed evidence write blocks completion rather than allowing an unsupported Good.

Deduplicate by event/response ID. Retrying delivery reuses that identity; distinct follow-ups remain distinct evidence, but five questions do not create five grades. Free-form conversations remain ephemeral; persistent learning evidence contains bounded kinds/tiers and opaque references, not questions, answers, prompts, or provider errors.

## 5. Attempt and command boundary

```mermaid
sequenceDiagram
    participant UI as Reader
    participant Local as Durable learning owner
    participant API as Target review service
    participant FSRS as Existing FSRS service
    UI->>Local: Prepare/start exact target attempt
    UI->>Local: Save help exposure before release
    Local-->>UI: Durable acknowledgment
    UI->>UI: Show help for the same target
    UI->>Local: Complete attempt with evidence watermark
    Local->>API: Replay exact operation chain
    API->>API: Validate owner, cycle, material and evidence
    API->>FSRS: Accept one server-derived grade
    API-->>Local: Stored receipt and next date
    Local-->>UI: Confirm result; advance without resubmitting
```

- Add target-native models and commands; do not put sentence help into the legacy word/phrase-only Reading signal table or reinterpret old numeric item IDs.
- Version preparation, attempt IDs, evidence, content revision, policy, due-cycle watermark, and completion together. Freeze the policy for an open attempt.
- Keep preparation bounded and paginated. A visible row or cached due count is not answer authority; unseen pages must not be declared complete.
- Reuse the transactional learning command/receipt and durable outbox infrastructure. No second journal or analytics-derived reconstruction.
- Serialize help writes and completion. Completion must include a contiguous accepted evidence watermark and must not race ahead of a pending hint/lookup.
- Under one transaction, validate account/source/target/cycle/material, compute the grade, invoke the existing FSRS owner, and persist the result, transition, and receipt.
- Same operation and payload return the stored result. Rebinding an operation ID fails. A competing completion for the same target/cycle cannot create another transition.
- After completion, further browsing/help is not a second answer to that attempt. A later due cycle gets a new admitted attempt.
- A queued client acceptance may advance after durable local storage, but cannot claim a server grade/date or confirmed sync. Desktop Local-Only uses its authoritative Python/SQLite backend for the same mapper and FSRS logic, not a JavaScript scheduling copy. Replay conflicts preserve evidence and block dependent writes, without silent rebasing.
- Restore active/pending attempts before refreshed queues. Bind all callbacks to account/backend/admission epoch, target, attempt, and material generation; source ID alone is insufficient.
- Preserve accepted results when loading the next target fails. Retry only advancement.
- Do not hold database sessions across help generation. Continue using the existing `llm_service` and bounded contextual lookup transport.

## 6. One-time migration: preserve and transform existing learning data

**Preserving history does not require supporting the old application protocol.** Replace the active grading owner once, while retaining the original records needed to explain and recover the migrated state. Do not keep both grading systems running.

1. Add the target/attempt/evidence/enrollment-link storage in Alembic and the Desktop SQLite revision ledger. Update backup/export/account-deletion inventories. Take a recoverable snapshot before an authorized migration; no migration is authorized by this plan.
2. Build an explicit mapping from existing records to canonical targets. Resolve historical source keys through proven aliases, combine duplicate origins into one target, and retain their original evidence and snapshots. Do not delete repeated evidence merely because it maps to one learning target.
3. Preserve existing scheduling state and transitions where the record history proves a one-to-one target correspondence. A single remaining visible highlight today is not, by itself, proof that every past result assessed only that highlight.
4. For old results covering several targets, inspect the saved session signals, completion records, and enrollment history for actual target attribution. Transform what the evidence supports, recording the original source and any derived interpretation. Never copy an article-level success or failure onto every target, or treat an untouched target as remembered.
5. Do not apply a blanket FSRS reset. Where per-target state cannot be reconstructed honestly, preserve the original history, retain valid due/status information where meaningful, and identify the specific initialization decision still needed. Resolve duplicate-state disagreements explicitly; never override Known, paused, withdrawn, or restricted state just to select the earliest date.
6. Preserve and migrate unfinished work when its target/material mapping is exact. Do not force-complete it. Before the one-time switch, synchronize pending work on the clients in use and account for retained Local-Only data. The server database alone cannot prove that offline queues are empty. This is a migration prerequisite, not an ongoing compatibility subsystem.
7. Change the backend, shared command/storage layer, Mobile, Web, and Desktop together. Remove the old grading routes and active owners rather than retaining compatibility facades, feature-flagged alternatives, or a custom old-client recovery UI. Preserve historical records/receipts as data, not executable legacy command support.

An authorized rollback must restore a coherent application/data state. It must not selectively reactivate stale aggregate schedules after target results have been accepted; any later restore must also preserve newly accepted learning activity.

### New enrollment after migration

Ordinary Reading and Sentence Study can still discover/enroll targets. Their existing lookup/study behavior is not a review attempt. All applicable new scheduling enrollment uses the target owner after the migration, so ordinary activity cannot recreate parallel aggregate schedules. Preserve applicable first-due/reactivation rules; opening or completing ordinary reading still does not enroll or grade by itself.

## 7. Implementation order

### Phase 1 — Confirm policy and add the target owner

- Use the agreed decisions in Section 9 and map production history before finalizing the data conversion.
- Define strict Pydantic target, attempt, help, completion, and conflict models under `app/models/learning/` first.
- Add target ownership/storage, the versioned mapper, and target review orchestration; reuse `review_scheduling_service.py` and existing cache invalidation.
- Register the new ORM models, routes, local record/command types, and migrations through the existing registries.
- Add bounded prepare/start/help/complete operations and exact retry receipts for the new owner. Replace the old active path in the coordinated release; do not add legacy protocol negotiation or fallback.
- Regenerate API types with `pnpm turbo gen:types` before clients consume new shapes. This is an implementation step, not a command run for this plan.

**Exit:** target commands can produce one result/transition without grading other targets or changing the FSRS algorithm.

### Phase 2 — Durable shared state and evidence

- Add a focused target-review subowner to the existing learning feature/local runtime, not a second outbox.
- Extend API ports, local replay/preparation, Web/Mobile storage, and Desktop Local-Only handling for the versioned target protocol.
- Adapt the chapter coordinator to target IDs and due cycles instead of aggregate Sentence/Reading completion keys.
- Reuse existing contextual lookup/sentence help with a frozen attempt reference and explicit reveal acknowledgments. Replace the old pre-reveal Forgot submission in Review; help must not also write an aggregate grade.
- Remove or redirect old Review entry points to the unified target owner. Keep ordinary Sentence Study behavior distinct from Review, not as a compatibility grading path.
- Make workspace entries, eligible counts, membership/cursors, local overlays, and invalidation target-aware. An earlier cycle's receipt must not suppress a newly due target forever.

**Exit:** cached/streamed help, retries, account changes, and offline restart keep the correct target evidence and never invent local grades/dates.

### Phase 3 — One UI on Mobile and Web/Desktop

- Replace type-specific rating/completion branches with the agreed common action and end state. Ship one implementation, without a legacy-protocol capability switch.
- Reuse the same canonical reader, highlights, help icon, drawer, and lookup tools. No new native module or full reader rewrite is planned.
- Keep Back/navigation/Skip separate from answering. Preserve explicit selection, restoration, reduced-motion behavior, safe areas, and source-filter continuity.
- Connect helper events to the active frozen attempt; do not grade adjacent text or a newly selected target through a late callback.
- Put copy/accessibility labels in `packages/i18n`. Keep difficulty judgments and scheduling logic out of platform components.

**Exit:** word, phrase, and sentence targets have the same full-article flow; no old-mode rating dock remains.

### Phase 4 — One migration and removal of the old grading paths

- Complete ordinary enrollment through the new target owner and remove the old active writers.
- Rehearse the approved one-time migration on an isolated copy only after separate authorization; record what was preserved, transformed, or could not be reconstructed. Do not reset unexplained cases to make the conversion pass.
- Ship the matching backend and clients as one coordinated change. Do not expose half-migrated targets or provide a second grading method.
- Update the maintained review/local-data/contextual-lookup playbooks and domain vocabulary when implementation establishes the new contracts.
- Keep only the data/history readers necessary to retain original learning records; remove obsolete grading routes, adapters, and presentation branches.

**Exit:** one authoritative grading owner, one user-facing flow, the fullest truthful migration of existing history, and no ongoing legacy-client support.

## 8. Code map

Introduced modules are marked **new**. Target commands use the existing durable local-learning boundary rather than a separate grading API.

| Boundary                                     | Main locations                                                                                                                                                                                                  |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New target contracts/owner                   | **new** `app/models/learning/reading_target_review_{orm,schemas}.py`, `app/services/learning/reading_target_review_service.py`, existing `app/api/routers/learning/local_learning.py`                           |
| Shared FSRS and removal of old grading paths | `app/services/learning/review_scheduling_service.py`, `review_command_service.py`, `reading_review_service.py`, `local_learning_service.py`                                                                     |
| Workspace projection                         | `app/models/learning/review_workspace_schemas.py`, `app/services/learning/review_workspace_service.py`, `packages/api/src/endpoints/review-workspace.ts`                                                        |
| Migration/storage                            | `alembic/versions/`, `app/db/local_schema.py`, existing enrollment/locator migration and account data inventories                                                                                               |
| API and durable client data                  | `packages/api/src/endpoints/`, `packages/shared/src/localData/features/learning.ts`; **new** `packages/shared/src/hooks/useReadingTargetReview.ts`; protocol-2 commands through the existing local-learning API |
| Shared chapter/help                          | `packages/shared/src/hooks/useReviewChapterSession.ts`, `useReviewSentenceHelp.ts`, `packages/shared/src/contextualLookup/`                                                                                     |
| Mobile                                       | `apps/mobile/src/features/review/ReviewChapterWorkspace.tsx`, `ReviewSentenceHelpPanel.tsx`, `apps/mobile/app/reading/[id].tsx`, existing dictionary/contextual lookup presentation                             |
| Web/Desktop                                  | `apps/web/src/views/reviewWorkspace/ReviewChapterWorkspace.tsx`, `ReviewSentenceHelpPanel.tsx`, `apps/web/src/components/reading/ReadingMode.tsx`, `WordInspector.tsx`, Desktop local-data/sidecar adapters     |
| Language and guidance                        | `packages/i18n/`, [review queues](../playbooks/content-review-queues.md), [local data](../playbooks/local-data.md), [contextual lookup](../playbooks/contextual-lookup.md)                                      |

## 9. Confirmed strategic decisions

1. **Approved — Target grain:** one word/phrase/sentence in a canonical sentence context; article is the container, not a fourth hidden grade.
2. **Approved — Completion interaction:** the full article reader stays. Continue saves only the highlighted target and then focuses the next target. No fixed-size rounds or article-end target-confirmation screen. Skip, Back, untouched targets, and manual navigation do not grade.
3. **Approved — Grading:** the Section 4 help-severity rule, not the old article `0 / 1–2 / 3+` lookup-count rule. Do not infer failure from free-text question count or language.
4. **Confirmed — Migration goal:** keep and transform as much real history and scheduling state as possible in one careful conversion. Fresh per-target state is not the default; investigate actual attribution before deciding unreconstructable cases.
5. **Confirmed — Release approach:** the product is unreleased. Make one coordinated change and remove the old grading implementation. No legacy-client support or dual-protocol rollout.

Uncertainty to retain: assistance is only a proxy for recall; explicit completion cannot prove attention or knowledge. Do not claim the rubric is calibrated from this discussion.

### Production context, observed 2026-11-15 UTC

Read-only inspection of release `v0.6.68`, schema `a53c81e7d902`, found:

- Three active accounts; one owns all 153 Sentence and 37 Reading review items.
- 538 Reading evidence records represent 449 distinct contextual lexical keys before Known filtering; 429 remain after filtering. Together with current Sentence projections and cross-owner deduplication, there are **591 candidate targets**, not a validated migration count.
- 45 Sentence/Reading transitions, 10 completed Reading sessions, and one unfinished Reading session with saved progress and one signal.
- 89 extra evidence rows share an existing contextual key, with identical stored sentence snapshots within each group. These are multiple historical records, not permission to delete history.
- 265 evidence keys encode a source different from the current Item's source. Their other key coordinates agree; exact historical alias/material validation is still required. Completed-session snapshots remain historical authority.
- 685 global Known records across two accounts. All current review Item source IDs matched existing Units; this does not prove every sentence anchor against the current article text.

The initial inspection exported aggregates only and did not change learning data. A subsequent authorized SQL/Clip backup was verified and restored into isolated PostgreSQL 17.11. The full deployed-to-candidate interval, `a53c81e7d902 → b641c8f2a903 → c752d9e3ba14`, has now passed real Alembic conversion and an independent artifact audit. Original-column data, historical schedules, provenance and the intended sequence behavior were checked; rerunning at head was a no-op. This is an intermediate current-code qualification using an isolated operator environment, not final release-image/role/Compose qualification or a complete content-recovery backup.

### Approved disposition after restored-data preflight

The read-only preflight and subsequently audited isolated conversion account for **612 targets and 702 origins**, including Known/paused targets, with no structural blockers. These supersede the initial 591-target estimate. The observed counts are verified for the retained rehearsal snapshot, not a blanket approval for later live data.

- **205 targets** derive from trained histories without provable individual attribution: 197 active and 8 paused. The owner explicitly approved retaining their due dates and pause/Known barriers while initializing separate **ungraded** FSRS memory (null memory parameters/last review, learning step 0). Preserve all originals/provenance and create no synthetic review transition.
- The other **407 targets** retain admissible scheduling state. Across both groups, 22 targets are Known/paused.
- Retain the unfinished historical session/signal as history only. Conversion creates **zero attempts and zero help events**; old navigation or lookup signals are not current answer exposure.
- Independently verify every canonical sentence before approving conversion. SQL metadata alone does not satisfy this gate. Recompute the final fingerprint in a controlled writer-freeze window; a prior backup fingerprint is not blanket approval for later live state.

### Approved historical-context resolution

The provenance investigation recovered all nine initially mismatching contexts. Eight have exact, uniquely source-linked lexical occurrences in current canonical sentences; the remaining phrase is absent from both its recovered context and its source item. The owner explicitly chose **“Project 8; retain 1 unresolved”**, separately from the scheduling decision above.

- Preserve every original row/context/highlight and schedule snapshot. Record the eight reviewed derivations and three coordinate moves explicitly; only the new targets use the independently verified canonical contexts. Keep their proposed UUIDs stable.
- Retain the unsupported case as visible, blocked historical evidence with its original identity and approved scheduling state. It has no canonical material proof, reader launch, review eligibility or target evidence writes. Do not convert it to a different word or a whole-sentence target.
- The revised complete accounting is **612 retained target records / 702 origins: 611 canonical, one unresolved**. All 205 previously approved memory-initialization identities remain separately bound; no synthetic grade, attempt or help event is introduced.
- Unresolved visibility must survive future Unit replacement, Known/pause changes and loss of current source availability without granting source access. These service-level guards and the full restored-copy conversion passed the intermediate qualification. Final-image authenticated application and physical-device verification remain separate gates.

A subsequent actual-resolver audit found ten canonical lexical targets without a resolved span. Five were positioning bugs: two literal non-Latin words and three phrases whose adjacent unchanged tokens have intervening punctuation. The corrected resolver positions these actual spans without changing dictionary eligibility, stemming words or skipping lexical tokens. It preserves the previous 600 successful positions; the retained corpus now resolves 605 lexical targets plus its whole-sentence target. UI lookup/help must continue using the target's logical query, not replace it with a differently punctuated source string.

The other five queries are nonliteral: two inflections and three discontinuous phrases. **The owner explicitly chose removal rather than additional matching or unresolved-entry logic**, emphasizing that the product is unreleased and malformed data can be removed. Limit this to the exact five audited review entries. Preserve the verified backup and other learning history; remove only their newly migrated target projections and unused new schedules when the zero-attempt/help/transition guards hold, leaving original historical records untouched. Do not delete the five repairable cases, infer new spans, expand the 205 scheduling-policy membership, or change the previously approved unresolved entry. Qualify and account for this bounded cleanup separately from the immutable 612-target rehearsal.

The pre-install device snapshot had no pending local operations. The final APK was installed without uninstalling or clearing Android app data; this does not establish post-install SQLite byte equality. Focused production acceptance is recorded below. Under the owner's reduced recovery scope, Runtime 2.4.3's explicit `restore --retain-content` path passed a fresh synthetic same-host v2 SQL/Clip restore, failure, forensic retry and normal resume. This proves the bounded lifecycle and retained configuration/local-file behavior, not final-image original-data recovery, external host-port reachability or S3 object availability. Its use requires original local/S3 content, bindings and configuration to remain intact. Default `--database-only` still cannot reopen the application. No full S3 export or independent offline-content recovery is required; do not bypass recovery markers or claim that unchanged storage has been independently backed up.

## 10. Acceptance and verification boundaries

### Behavior examples for later acceptance

Continue confirms only the active target; each example uses the same full article reader.

- Review one target without help and explicitly Continue: one estimated Good and one FSRS transition.
- Reveal a word definition: only that word's admitted attempt receives full-answer evidence; the rest of the article is unchanged.
- Use a limited sentence hint: Hard if completed without a later full reveal/unresolved flag; full meaning makes it Again and cannot be upgraded by closing help.
- Ask more questions/change language: no automatic penalty from count or locale alone.
- Failed help before release: no reveal event. Cached or partially streamed help already admitted for display: evidence survives closing/cancellation.
- Skip/navigate/leave: no new grade for that target. Finish cannot grade unseen targets in bulk.
- Double-tap, reconnect, restart, or race two clients: one accepted result per target/cycle; pending evidence is not bypassed.
- Save accepted, next target unavailable: retain the result and retry advancement only.
- Source revision or account change: preserve evidence, withdraw invalid actions, and never move the answer to a different target. The one-time migration must separately account for retained client evidence without keeping an old grading protocol alive.
- A migrated target later becomes due again: old completion overlays do not keep it hidden.

### Respect the user's execution limits

The owner subsequently authorized implementation (including parallel implementation agents), existing focused suites/static checks/builds, profiling and automation on the ADB-connected physical Android phone using the production account/data. The owner selected coordinated **live production deployment/testing**, conditional on a verified backup, isolated restored-production migration rehearsal and focused checks. Final authorized device review acceptance may change live learning history. After a checkpoint-only pause, the owner explicitly resumed all remaining work and requested autonomous implementation and self-verification, reserving their involvement for final acceptance and feedback; the safety and data-policy gates remain in force.

Do not add new unit tests, use Git worktrees, commit/push implicitly, or use scratchpad tools. Existing tests may be updated for changed contracts; retire only genuinely obsolete protocol-only cases, without skipping failures or weakening meaningful assertions. Preserve unrelated prototypes and do not package their embedded content. Prefer focused coverage and report new-contract gaps rather than claiming old tests prove new behavior. Do not claim a performance improvement without a valid comparison; the initial installed-app baseline is blocked.

Existing coverage to consult and run where applicable:

- `tests/test_review_scheduling_service_unit.py`, `tests/test_reading_review_service.py`, `tests/test_review_workspace.py`.
- `tests/test_local_learning_evidence.py`, `tests/integration/test_local_learning_postgres.py` for actual PostgreSQL write serialization.
- `tests/test_epub_unit_migration.py`, `tests/test_local_sqlite_migration_ledger.py` for history preservation and SQLite recovery.
- `packages/shared/src/hooks/useReviewChapterSession.test.tsx`, `useReviewSentenceHelp.test.tsx`, and existing shared learning/contextual lookup coverage.

Follow [post-change verification](../playbooks/post-change-verification.md) with change-scoped checks and evidence for application, migration and device claims. Documentation edits additionally require whitespace, path, link and claim validation. Do not stage, modify, or package the three unrelated Web prototype files.

### Final closeout

- The coordinated migration and exact-five cleanup completed with writers stopped. Normal resume passed health/ingress checks and maintenance is off. Fresh SQL/Clip backup and prior release artifacts remain available; existing content storage was preserved, not exported.
- Existing focused backend, shared, Web/Mobile and browser checks passed. Independent-review findings were corrected before the final builds; no additional qualification campaign was added.
- On the physical phone, a migrated word target opened in the full reader. Scrolling, Back and reentry preserved it; full-meaning help displayed, and one Continue advanced to the next target. Read-only production verification found exactly one completed target/transition, matching full-meaning evidence, an Again result and an FSRS next date. The next target remained open and ungraded.
- Native phrase/sentence entry, finished/return, not-due browsing and history UI continuity were not separately exercised. No formal native performance comparison or old-reader improvement is claimed. Private operational receipts and reading screenshots remain outside Git.
- Commit-time checks corrected Web callback-ref synchronization and passed the full frontend gate plus static/security gates. The broader Web E2E run was **not green**: 102 passed, 20 failed, one flaky and 34 skipped. Failures span Comic/PDF, Podcast, Statistics and ordinary Reading/Sentence Study; their baseline status has not been established. They remain an explicit follow-up rather than a new broad repair campaign. The commit-time Web cleanup was validated locally, not redeployed.
