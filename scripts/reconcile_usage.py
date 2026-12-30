"""Operator-only ledger reconciliation from an explicit final vendor receipt.

This CLI never submits provider work. Original attempt pricing/windows remain in
force. A local socket close is insufficient evidence of remote termination.
"""

import argparse
import asyncio
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


async def run(args):
    from app.services.usage.runtime import get_usage_runtime
    from app.models.usage.orm import UsageAttempt

    runtime = get_usage_runtime()
    service = runtime.service
    if args.receipt is None:
        await service.recover()
        print(json.dumps(await service.pending(), indent=2))
        return
    receipt = json.loads(args.receipt.read_text(encoding="utf-8"))
    required = {
        "attempt_id",
        "receipt_key",
        "terminated",
        "evidence",
        "quantities",
        "product_units",
    }
    if (
        not isinstance(receipt, dict)
        or set(receipt) != required
        or receipt["terminated"] is not True
        or not isinstance(receipt["receipt_key"], str)
        or not receipt["receipt_key"].strip()
    ):
        raise ValueError(
            "Require a complete final receipt with confirmed termination and a durable receipt key"
        )
    async with service.sessions() as db:
        attempt = await db.get(UsageAttempt, receipt["attempt_id"])
        if attempt is None:
            raise ValueError("Unknown attempt")
        operation_id = attempt.operation_id
    await service.settle(
        receipt["attempt_id"],
        quantities=receipt["quantities"],
        product_units=receipt["product_units"],
        evidence=receipt["evidence"],
        final=True,
        receipt_key=receipt["receipt_key"],
        reconcile=True,
    )
    # Other attempts in a multi-call workflow can still own capacity.
    await service.finish(operation_id, only_if_idle=True)
    print("Final receipt recorded; original pricing and allowance windows retained.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--receipt",
        type=Path,
        help="Explicit final provider/invoice receipt JSON; without it, list pending attempts",
    )
    args = parser.parse_args()
    asyncio.run(run(args))


if __name__ == "__main__":
    main()
