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

Commit and deploy the selected three files together through the existing backend
and worker deployment procedure. Git commits alone do not reload running
services. No additional service, UI or special deployment pipeline is required.
