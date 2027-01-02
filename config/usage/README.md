# Usage configuration

These JSON files illustrate the tariff, exchange rate and usage policy formats.
The default catalog contains reference prices, not approved rates. Feature
profile lists are empty and USD budgets are unset by default. Keep credentials
out of all three files.

```bash
python scripts/check_usage_config.py
python scripts/check_usage_config.py --config-dir config/usage --previous /path/to/previous/usage
```

One local command validates fields/references and previews fixed synthetic usage
without starting the app or calling providers. The current imports can load
local App settings, so run it from a credential-free checkout/environment for
isolated checks. The preview reuses the runtime cost function. Missing FX and
unresolved rates are shown as unavailable, not zero. A reference preview uses
already-normalized quantities and is not proof of vendor billing rules.

- `provider-prices.json`: each profile binds an account reference, endpoint,
  protocol, region, requested/returned models, plan and allowed options. All
  prices are exact decimal strings with an explicit denominator and unit.
- `usage-fx.json`: versioned USD per unit of the native currency. Set
  `effective_from` and omit `effective_until` for a manually maintained rate.
  An explicit end is exclusive. No CNY rate is supplied by default. USD is identity.
- `usage-free-v1.json`: the four USD ceilings and per-feature model/quantity/rate
  limits. Missing or zero budget never means unlimited use.

An `approved` profile requires verified native tariff, quantity rounding/minima,
usage interpretation and enforceable work bound. Set the
applicable interval and approved account binding; unknown rules stay null in
reference profiles. `local_zero` requires a trusted `local://` deployment whose
external API cost is explicitly zero. Resource limits still apply. The status
field and policy allowlist do not bypass backend credentials, feature switches,
account eligibility, or atomic reservations.

For text chat, Fun-ASR publisher URLs, Podcast Clip and Fun-ASR captions, operators may choose
`status: "fixed_estimate"` in the price catalog. Bind the account,
endpoint, protocol and model, set `effective_from` (optionally `effective_until`),
leave `rules_verified` and `max_work_verified` false, omit `off_peak` and specify
positive rates for **every** required meter. For chat and publisher URLs,
unknown increments and minima may stay null: price the normalized tokens or
billed seconds directly. Allowlist the ID under `text_ai`, `publisher_transcription`,
`podcast_clip` or `realtime_captions` respectively, never under the general upload
allowance.

The app checks spent amounts plus outstanding holds plus the new reservation
against all four budgets. It reserves before submission and replaces the hold
with reported usage at the original rates and FX. Missing evidence retains the
hold. An estimated price does not make a provider receipt an estimate, or
promise that the vendor's invoice will match. Older backends cannot read this
status, including in historical snapshots.

For Clip, captions and dictation in Beijing or Singapore, specify an explicit
increment and minimum for the decimal `audio_seconds` meter. The task uses
`pcm16_duration_v1`; cost is estimated from submitted PCM. Bind the exact
regional model, not a presumed equivalent alias. Captions and dictation share
one time quota; Clip has its own action quota and a single short-audio attempt.

Continuous Fun-ASR captions metered only by `audio_seconds` initially hold up
to 60 seconds. The server funds each additional minute **before** forwarding a
frame that needs it. The same task, tariff and UTC windows apply throughout;
`session.ready` advertises a ceiling, not guaranteed credit. If an extension
is denied, the server finishes the funded audio before reporting the error.
Dictation and connection-priced sessions still reserve their full fitted limits.

For audio-only Fun-ASR captions and dictation, stopping input (including a
client disconnect or the session deadline) allows up to eight seconds for a
terminal response after `finish-task`. This does not fund more audio or extend
connection-priced sessions. A matching `task-finished` settles submitted PCM
before `session.completed`. A matching `task-failed` proves execution ended,
not what it cost: release only that attempt's capacity and retain its product
and money holds. The voice slot is released when no other work keeps it active.

A proven failure before `run-task` releases the hold. An unknown outcome after
handoff retains the cumulative hold and capacity, not just the last minute.
Neither elapsed time, a closed socket, zero PCM nor a missing or mismatched
terminal task ID proves that an earlier task stopped or was free.

Existing `beta_estimate` profiles still require and honor their end date.
To remove that deadline, switch to `fixed_estimate` and omit `effective_until`.
Install a compatible reader before activating open-ended FX or fixed captions;
retain it for settlement even if the policy is rolled back.

Cost calculation prices a complete billing entity or cumulative target. It sums
exact fractions, converts with the captured FX and rounds upward to whole
micro-USD once. Do not round every event, token or renewal separately. Provider
adapters must first remove overlapping usage categories and identify cumulative
receipts. Historical attempts retain serialized tariff/FX/rule snapshots; file
edits never rewrite their bills. A configuration rollback must still use tariffs
that are applicable at the vendor.

Hosted operators explicitly select `USAGE_ENFORCEMENT=on`,
`USAGE_PROVIDER_ACCOUNT_REF`, the global paid-provider switch and each feature
switch. Use the three static `USAGE_*_PATH` settings (restart to change) or set
`USAGE_BUNDLE_ROOT` for [versioned activation](../../docs/playbooks/hosted-usage.md#versioned-activation).
The latter never falls back to static files. Existing personal/self-host runtimes use
`self_hosted`; a request header cannot change this mode. Invalid hosted config
blocks generation while ordinary learning and authorized cache reads continue.
The account reference is a credential-free identifier for the configured server
account; its binding must match the actual provider endpoint and model.

## Optional policy controls

- `capacity` replaces the process settings for operation, attempt, voice and
  queue ceilings as one complete object. Feature `max_active_per_user` and
  `max_active_global` cap active operations across workers, including unresolved
  execution. Lowering a limit blocks new claims; it does not evict current work.
- Optional `capacity.user_collocation_waiting_sentences` and
  `capacity.user_collocation_prefetch_batches` replace the corresponding
  shared Reading limits with per-account limits **within each App process**.
  Omit either field to keep its shared limit. Zero disables waiting or prefetch
  respectively. A prefetch batch processes up to five sentences sequentially
  and never joins the foreground queue. Neither setting changes active detection
  slots or metered operation and attempt limits. Upgrade all readers before
  adding these fields to a bundle.
- `paid_speech.queue_wait_seconds` bounds waiting for an available slot before
  synthesis. Zero means immediate rejection. It does not retry a provider call.
  `realtime_captions.dictation_max_seconds` further limits dictation within
  the same time and start counters as continuous captions.
- `text_routes` selects one or both configured `primary` and `fallback` roles
  in execution order. Each requires a distinct eligible destination. Omit it
  to retain [existing routing](../../docs/playbooks/environment-configuration.md#unified-llm-endpoints-and-fallback).
  Each started attempt has its own cost; the first
  submission consumes the action once. Use one fixed internal rate per meter.
  Reservations and settlement use the same rates, regardless of time or day.
  When a vendor offers discounts, the undiscounted rate is a conservative
  budget estimate, not a prediction of the final invoice. Omit `off_peak`;
  only previously recorded discounts are honored for old receipts.
- A `publisher_transcription` entry separates publisher episodes from uploads
  without changing the client feature name. It uses `audio_transcription`
  catalog profiles with the publisher receipt contract. Omitting the entry
  preserves legacy accounting; an empty allowlist disables publisher work.
  Use either daily and monthly limits or `weekly` milliseconds, resetting at
  Monday 00:00 UTC. `weekly_grace` can finish an episode only when the base
  allowance still has time left. Set `reserve_user_estimate` to hold the
  estimated duration cost against the individual budgets only; the platform
  always holds the full single-track request bound at the selected price.
  An underestimated episode settles in
  full against its original windows, without carrying a deficit forward.

## Hosted Kitten Nano

The `kitten_nano_hosted` reference profile in `provider-prices.json` assumes
**USD 15.00 per 1,000,000 characters** for Pay As You Go planning, using the
[Kitten TTS 2 list rate](https://kittenml.com/#pricing). The
[model docs](https://docs.kittenml.com/models) distinguish `kitten-tts-2-nano`
from Kitten TTS 2. The estimate is neither a confirmed Nano tariff nor a cap
on actual charges. The HTTP `speech_synthesis` contract counts submitted
Unicode characters (`tts_unicode_v1`, `billable_characters`); vendor billing
entity, rounding and minimum charges are unverified.

Before offering Kitten with `USAGE_ENFORCEMENT=on`:

1. In your deployment's catalog, fill in the matching non-secret account
   reference, plan and effective dates. Verify the actual Nano currency, rate,
   billing unit, rounding and minimum charge, and that the contract and server
   work bounds cover the plan. Record the evidence before marking it approved.
2. In your deployment's policy, add the approved profile ID to
   `features.paid_speech.profile_ids`. Set its daily/monthly character caps,
   starts per minute, maximum input characters and output bytes, and maximum
   attempts. Set the per-user and app-wide daily/monthly USD budgets.
3. Run the checker above on the candidate bundle before rollout. A valid schema
   is not proof of the tariff. The backend also needs `KITTEN_TTS_API_KEY`,
   `USAGE_PAID_PROVIDER_CALLS_ENABLED=true`, and `USAGE_PAID_SPEECH_ENABLED=true`
   when you are ready to offer paid speech.

## Feature contracts

Every offered feature also requires `max_attempts_per_operation`. Text input is
bounded before submission and the configured maximum output is sent to the
provider. Larger multi-call workflows use named `workflows` bounds. For example,
`library_collections` needs explicitly selected `max_input_units`,
`max_output_units`, and `max_attempts` sufficient for taxonomy, both assignment
passes, repairs and empty-content retries. Before submitting anything, fund
the entire request plan for **each** selected endpoint. Workflows without a
per-request plan reserve the configured maximum. `max_attempts_per_operation`
must cover the sum of the configured attempt ceilings (twice the workflow bound
for two endpoints), and budgets must cover the planned holds. Each lane consumes
only its exact allowlisted profile; uncertain primary liability is never
transferred to a backup. Unused slots are canceled on workflow completion.
No sample values in documentation grant an allowance. Clients send one `Idempotency-Key` per
intentional action and retain it across transport retries; replay returns the
existing operation status without repeating upstream work.

### Library organization example

The [synthetic example](../usage-examples/library-collections.json) illustrates
the `features.text_ai` fields for two explicit `text_routes`. The attempt
limits include headroom for the test fixture. These values are not defaults.
The example does not enable a feature or set a budget.

Both initial and pending previews use `library_collections`. Each selected
route reserves two taxonomy calls (including one possible repair) plus two
assignment calls per batch of up to 80 items. Count only the items being
organized: 1–80 items reserve four calls per route, 81–160 reserve six.
A pending preview counts only pending items. A single endpoint that retries
empty responses in place also needs room for those retries.

Each call uses the workflow input ceiling and the requested output cap for
that step. Input limits apply to the serialized UTF-8 bytes of each call,
including tools and template allowances. A character count alone does not
establish that a request fits. The output limit must cover the larger of the
taxonomy and assignment requests. Unused repair and fallback holds are released.

### Text and media tariffs

Supported hosted text usage contracts are `deepseek_chat_v1`, `openai_chat_v1`,
`dashscope_chat_v1`, and `minimax_chat_v1`, with disjoint cached/uncached input and
completion output (including reasoning). A different usage shape needs adapter
qualification. Unknown combinations stay unavailable.

The media inventory is deliberately explicit:

| Path                                                               | Protocol / usage contract                                       | Normalized meter                                                         |
| ------------------------------------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Deepgram, Edge, Kitten Nano, approved worker HTTP TTS              | `speech_synthesis` / `tts_unicode_v1`                           | Submitted Unicode characters; presets/default only                       |
| Qwen realtime TTS, Deepgram Flux                                   | `live_session` / `interactive_unicode_v1`                       | Submitted characters; optional connection seconds                        |
| Voxtral, FunASR, Xfyun captions and alignment                      | `live_session` / `pcm16_duration_v1`                            | Accepted 16 kHz mono PCM bytes / 32,000; optional connection seconds     |
| Gemini conversation                                                | `live_session` / `gemini_live_bounded_v1`                       | Disjoint text/audio input/output tokens, per response                    |
| Aliyun official, server-configured ASR worker, known local engines | `file_transcription` / `verified_audio_duration_v1`             | Full server-decoded audio duration                                       |
| Hosted Fun-ASR publisher enclosure                                 | `publisher_url_transcription` / `fun_asr_publisher_duration_v1` | Provider-billed seconds for money; original audio milliseconds for quota |
| Paddle official/local OCR                                          | `ocr_page` / `ocr_page_v1`                                      | Submitted pages; image pixels bound before admission                     |

These contracts require offerable profiles and explicit bounds; the table
grants no vendor-price approval. HTTP synthesis output limits count bytes. Interactive
synthesis output limits count PCM bytes; input limits count total session
characters. Qwen requires utterance billing and each utterance reserves a child
attempt, preserving vendor rounding. Caption/ASR input limits count milliseconds.
Conversation uses a full funded session: `max_output_units` is the provider's
per-response token cap; `max_attempts_per_operation` also caps response turns.
Its profile must declare one verified `context_window_tokens` allowed option,
which bounds repeated retained context on every response. The upstream token cap
and server audio/time/turn bounds all apply. No video or extra paid options are
accepted. Missing modality usage retains uncertainty. Explicit independently
approved local speech uses `USAGE_LOCAL_SPEECH_WORKER_ID` to bind an operator-owned
worker to `local://speech/<id>`; this is a server trust decision, never a client
option, and remains subject to account and resource limits. The paid-speech
switch does not disable that zero-cost binding or device/browser pronunciation.

Byte-verified file ASR copies/downloads into an owned bounded snapshot,
decodes every audio frame before admission, and submits those verified bytes.
Official Aliyun uses an owned expiring staging URL for this contract. Hosted ASR
overrides must match the server worker account and endpoint. The worker protocol
must support durable jobs; hosted mode does not fall back to a second legacy
submission. Worker API-key routes remain internal and do not make a second
public-account admission.

The hosted publisher contract is separate from verified-byte uploads, even at
the same endpoint. Audio estimates are admission hints only; RSS duration and
segment timestamps are not billing evidence. See [Podcast Transcription
Deployment Modes](../../docs/playbooks/podcast-transcription-deployment-modes.md#fun-asr-for-public-publisher-episodes)
for the request bound and the two required provider receipt fields.

Hosted Voice Lab STT/assessment and legacy Deepgram sockets are closed at the
server boundary. Qualified production voice modules own live sessions. Discovery
omits unapproved providers. The Voice Lab text endpoint goes through the shared
text boundary. Self-hosted behavior is preserved.

Recovery runs with the backend and only polls saved provider task references.
Completed tasks settle against their original snapshot; confirmed failed tasks
release execution capacity but retain possible monetary charges. Unknown remote
execution and lost finite responses retain both liabilities. No automatic paid
retry occurs. Stale unsubmitted holds are canceled after one day under the same
atomic state lock, preventing a late caller from submitting afterward.

```bash
python scripts/reconcile_usage.py
python scripts/reconcile_usage.py --receipt /private/final-provider-receipt.json
```

The second command is an operator action with a final receipt containing exactly
`attempt_id`, `receipt_key`, `terminated: true`, `evidence`, `quantities`, and
`product_units`. Use a durable vendor/invoice receipt key and independently
confirmed termination. A connection close is insufficient. A final receipt can
resolve an uncertain attempt or correct a settled one, never a still-running
submission. An estimate cannot clear uncertainty. For a publisher URL,
include the verified original audio milliseconds as `product_units`, even for
an invoice correction. Never substitute the RSS estimate for a missing duration.
The command records immutable evidence, uses the original tariff/FX/windows,
and is idempotent for the same receipt. It never resubmits provider work.
Retain expired provider credentials outside these files as needed to reconcile
older account bindings.

Keep the three files together in protected operator storage, never in public
Git. Static paths require a restart. For an opted-in versioned root, use the
authenticated activation procedure; copying files alone is not activation.
