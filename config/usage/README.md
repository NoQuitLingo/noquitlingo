# Usage configuration

These three JSON files are the editable source of truth for tariffs, FX and the
free policy. Credentials do not belong here. The initial catalog contains a few
reference tariffs from the owner's October 30 offline research; it grants no
production approval. All feature profile lists and USD budgets start unset.

```bash
python scripts/check_usage_config.py
python scripts/check_usage_config.py --config-dir config/usage --previous /path/to/previous/usage
```

One local command validates fields/references and prints a small fixed synthetic
usage preview. It imports neither application settings nor provider clients and
makes no network requests. The preview reuses the runtime cost function. Missing
FX and unresolved rates are shown as unavailable, not zero. A reference preview
uses already-normalized quantities and is not proof of vendor billing rules.

- `provider-prices.json`: each profile binds an account reference, endpoint,
  protocol, region, requested/returned models, plan and allowed options. All
  prices are exact decimal strings with an explicit denominator and unit.
- `usage-fx.json`: USD per unit of the native currency, with an explicit version
  and validity interval. No CNY conversion has been selected. USD is identity.
- `usage-free-v1.json`: the four USD ceilings and per-feature model/quantity/rate
  limits. Missing or zero budget never means unlimited use.

A profile can be offered only after its native tariff, quantity rounding/minima,
usage interpretation and enforceable work bound have been verified. Set the
applicable interval and approved account binding; unknown rules stay null in
reference profiles. `local_zero` requires a trusted `local://` deployment whose
external API cost is explicitly zero. Resource limits still apply. The status
field and policy allowlist do not bypass backend credentials, feature switches,
account eligibility, or atomic reservations.

Cost calculation prices a complete billing entity or cumulative target. It sums
exact fractions, converts with the captured FX and rounds upward to whole
micro-USD once. Do not round every event, token or renewal separately. Provider
adapters must first remove overlapping usage categories and identify cumulative
receipts. Historical attempts retain serialized tariff/FX/rule snapshots; file
edits never rewrite their bills. A configuration rollback must still use tariffs
that are applicable at the vendor.

Hosted operators explicitly select `USAGE_ENFORCEMENT=on`, the three
`USAGE_*_PATH` settings, `USAGE_PROVIDER_ACCOUNT_REF`, the global paid-provider
switch and each feature switch. Existing personal/self-host runtimes use
`self_hosted`; a request header cannot change this mode. Invalid hosted config
blocks generation while ordinary learning and authorized cache reads continue.
The account reference is a credential-free identifier for the configured server
account; its binding must match the actual provider endpoint and model.

Every offered feature also requires `max_attempts_per_operation`. Text input is
bounded before submission and the configured maximum output is sent to the
provider. Larger multi-call workflows use named `workflows` bounds. For example,
`library_collections` needs explicitly selected `max_input_units`,
`max_output_units`, and `max_attempts` sufficient for taxonomy, both assignment
passes, repairs and empty-content retries. The workflow reserves this whole
bounded envelope first and cancels unused child reservations. With LLM fallback,
it conservatively funds `workflows.<name>.max_attempts` slots for **each**
configured endpoint before submitting anything. `max_attempts_per_operation`
must cover their sum (twice the workflow bound for two endpoints), and budgets
must cover both sets of holds. Each lane consumes only its exact approved
profile; uncertain primary liability is never transferred to a backup. Unused
slots are canceled on workflow completion. No sample values
in documentation grant an allowance. Clients send one `Idempotency-Key` per
intentional action and retain it across transport retries; replay returns the
existing operation status without repeating upstream work.

Supported hosted text usage contracts are `deepseek_chat_v1`, `openai_chat_v1`,
`dashscope_chat_v1`, and `minimax_chat_v1`, with disjoint cached/uncached input and
completion output (including reasoning). A different usage shape needs adapter
qualification. The Zhipu image contract is `glm_image_request_v1` on the fixed
image endpoint/model, with an explicit `size` allowlist. One shared image flight
has one authenticated funding owner; later authorized cache reads are free of
new generation allowance. Unknown combinations stay unavailable.

The media inventory is deliberately explicit:

| Path                                                               | Protocol / usage contract                           | Normalized meter                                                     |
| ------------------------------------------------------------------ | --------------------------------------------------- | -------------------------------------------------------------------- |
| Deepgram, Edge, approved worker HTTP TTS                           | `speech_synthesis` / `tts_unicode_v1`               | Submitted Unicode characters; presets/default only                   |
| Qwen realtime TTS, Deepgram Flux                                   | `live_session` / `interactive_unicode_v1`           | Submitted characters; optional connection seconds                    |
| Voxtral, FunASR, Xfyun captions and alignment                      | `live_session` / `pcm16_duration_v1`                | Accepted 16 kHz mono PCM bytes / 32,000; optional connection seconds |
| Gemini conversation                                                | `live_session` / `gemini_live_bounded_v1`           | Disjoint text/audio input/output tokens, per response                |
| Aliyun official, server-configured ASR worker, known local engines | `file_transcription` / `verified_audio_duration_v1` | Full server-decoded audio duration                                   |
| Paddle official/local OCR                                          | `ocr_page` / `ocr_page_v1`                          | Submitted pages; image pixels bound before admission                 |

These contracts require approved profiles and explicit bounds; the table grants
no vendor-price approval. HTTP synthesis output limits count bytes. Interactive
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

File ASR copies/downloads into an owned bounded snapshot, decodes every audio
frame before admission, and submits those verified bytes. Official Aliyun uses
an owned expiring staging URL. RSS duration and ASR segment endpoints are not
billing evidence. Hosted ASR overrides must match the server worker account and
endpoint. The worker protocol must support durable jobs; hosted mode does not
fall back to a second legacy submission. Worker API-key routes remain internal
and do not make a second public-account admission.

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
confirmed termination. A connection close is insufficient. The command records
an immutable correction, uses the original tariff/FX/windows, and is idempotent
for the same receipt. It never resubmits provider work. Retain expired provider
credentials outside these files as needed to reconcile older account bindings.

Commit and deploy the selected three files together through the existing backend
and worker deployment procedure. Git commits alone do not reload running
services. No additional service, UI or special deployment pipeline is required.
