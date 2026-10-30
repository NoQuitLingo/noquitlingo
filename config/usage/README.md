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
bounded envelope first and cancels unused child reservations. No sample values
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

Commit and deploy the selected three files together through the existing backend
and worker deployment procedure. Git commits alone do not reload running
services. No additional service, UI or special deployment pipeline is required.
