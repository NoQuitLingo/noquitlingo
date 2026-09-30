"""Pure HTTP planning and wire parity using the existing managed-byte harness."""

from dataclasses import FrozenInstanceError, replace

import pytest
from starlette.responses import Response

from app.services.core.managed_byte_response import (
    ManagedBytePlan,
    ManagedByteRead,
    ManagedStreamingResponse,
    managed_object_response,
    plan_managed_object_response,
)
from app.services.core.managed_storage import MAX_OBJECT_BYTES, StorageError
from app.services.core.observability import ApplicationError
from tests.test_managed_byte_response import (
    body,
    files as files,
    payload,
    run_response,
)

PRIVATE_HEADERS = {
    "Cache-Control": "private, no-store",
    "Content-Encoding": "identity",
    "X-Content-Type-Options": "nosniff",
}


@pytest.fixture
def admitted():
    # No receipt, storage or account is needed to plan this metadata.
    return ManagedByteRead("object", 20, "a" * 64, "application/pdf", ("domain", 123))


async def assert_response_matches_plan(admitted, files, plan, *, method, **conditions):
    files.receipt = replace(
        files.receipt, size_bytes=admitted.size_bytes, sha256=admitted.sha256
    )
    response = await managed_object_response(
        admitted, files, method=method, **conditions
    )
    assert files.lease_calls == [admitted.object_id]
    assert not files.storage.opens and not files.active_leases
    assert response.status_code == plan.status_code
    assert isinstance(response, ManagedStreamingResponse) is plan.has_body
    # Exact wire headers also rule out duplicate/missing Content-Type/Length.
    assert response.raw_headers == [
        (key.lower().encode("latin-1"), value.encode("latin-1"))
        for key, value in plan.headers.items()
    ]
    assert {name: plan.headers[name] for name in PRIVATE_HEADERS} == PRIVATE_HEADERS
    messages = await run_response(response, method=method)
    assert body(messages) == (
        payload(plan.start or 0, plan.length) if plan.has_body else b""
    )
    assert len(files.storage.opens) == int(plan.has_body)


def test_plan_is_frozen_pure_and_owns_its_headers(admitted):
    plan = plan_managed_object_response(admitted, method="GET")
    assert isinstance(plan, ManagedBytePlan)
    assert plan == plan_managed_object_response(admitted, method="GET")
    with pytest.raises(FrozenInstanceError):
        plan.status_code = 206
    plan.headers["Cache-Control"] = "changed by caller"
    plan.headers["X-Only-This-Plan"] = "test"
    fresh = plan_managed_object_response(admitted, method="GET")
    assert fresh.headers["Cache-Control"] == "private, no-store"
    assert "X-Only-This-Plan" not in fresh.headers


@pytest.mark.parametrize("method", ["GET", "HEAD"])
@pytest.mark.parametrize(
    "range_header,bounds,length",
    [
        (None, (None, None), 20),
        ("bytes=3-8", (3, 8), 6),
        ("bytes=12-", (12, 19), 8),
        ("bytes=-5", (15, 19), 5),
        ("bytes=-200", (0, 19), 20),
        ("bytes=8-999999999999999999999", (8, 19), 12),
        ("bytes=19-19", (19, 19), 1),
        ("bytes=0-0", (0, 0), 1),
        (" BYTES=01-02\t", (1, 2), 2),
    ],
)
async def test_whole_and_range_plan_parity(
    admitted, files, method, range_header, bounds, length
):
    plan = plan_managed_object_response(
        admitted, method=method, range_header=range_header
    )
    assert plan.status_code == (200 if range_header is None else 206)
    assert (plan.start, plan.end) == bounds
    assert plan.length == length
    assert plan.has_body is (method == "GET")
    expected = {
        **PRIVATE_HEADERS,
        "Accept-Ranges": "bytes",
        "ETag": plan_managed_object_response(admitted, method="HEAD").headers["ETag"],
        "Content-Type": "application/pdf",
        "Content-Length": str(length),
    }
    if range_header is not None:
        expected["Content-Range"] = f"bytes {bounds[0]}-{bounds[1]}/20"
    assert plan.headers == expected
    await assert_response_matches_plan(
        admitted, files, plan, method=method, range_header=range_header
    )


@pytest.mark.parametrize("method", ["GET", "HEAD"])
@pytest.mark.parametrize("condition", ["strong", "weak", "list", "star"])
async def test_not_modified_precedes_range_and_has_no_content_headers(
    admitted, files, method, condition
):
    admitted = replace(admitted, media_type="text/plain")
    etag = plan_managed_object_response(admitted, method="GET").headers["ETag"]
    conditions = {
        "if_none_match": {
            "strong": etag,
            "weak": "W/" + etag,
            "list": f'"unrelated,tag", W/{etag}',
            "star": "*",
        }[condition],
        "range_header": "invalid",
        "if_range": '"old"',
    }
    plan = plan_managed_object_response(admitted, method=method, **conditions)
    assert plan == ManagedBytePlan(
        304,
        {**PRIVATE_HEADERS, "Accept-Ranges": "bytes", "ETag": etag},
        None,
        None,
        0,
        False,
    )
    await assert_response_matches_plan(
        admitted, files, plan, method=method, **conditions
    )


@pytest.mark.parametrize(
    "condition",
    [
        '"other"',
        "W/other",
        '*, "other"',
        '"unterminated',
        '"bad" junk',
        pytest.param('"' + "x" * 8200 + '"', id="oversized-conditional"),
    ],
)
async def test_unmatched_or_malformed_condition_still_selects_range(
    admitted, files, condition
):
    conditions = {"if_none_match": condition, "range_header": "bytes=1-3"}
    plan = plan_managed_object_response(admitted, method="GET", **conditions)
    assert (plan.status_code, plan.start, plan.end, plan.length) == (206, 1, 3, 3)
    await assert_response_matches_plan(
        admitted, files, plan, method="GET", **conditions
    )


@pytest.mark.parametrize("method", ["GET", "HEAD"])
@pytest.mark.parametrize(
    "condition,partial",
    [
        ("strong", True),
        ("weak", False),
        ('"old"', False),
        ("Wed, 21 Oct 2015 07:28:00 GMT", False),
        ("", False),
    ],
)
async def test_if_range_parity(admitted, files, method, condition, partial):
    etag = plan_managed_object_response(admitted, method="GET").headers["ETag"]
    conditions = {
        "if_range": {"strong": " \t" + etag + "\t", "weak": "W/" + etag}.get(
            condition, condition
        ),
        "range_header": "bytes=1-3" if partial else "invalid",
    }
    plan = plan_managed_object_response(admitted, method=method, **conditions)
    assert (plan.status_code, plan.start, plan.end, plan.length) == (
        (206, 1, 3, 3) if partial else (200, None, None, 20)
    )
    assert plan.headers["ETag"] == etag
    assert ("Content-Range" in plan.headers) is partial
    await assert_response_matches_plan(
        admitted, files, plan, method=method, **conditions
    )


@pytest.mark.parametrize("method", ["GET", "HEAD"])
@pytest.mark.parametrize(
    "range_header",
    [
        "",
        "bytes=",
        "bytes=-",
        "items=1-3",
        "bytes=1-2,4-5",
        "bytes=20-",
        "bytes=9-3",
        "bytes=-0",
        "bytes=+1-2",
        "bytes=1 -2",
        "bytes=１-２",
        "bytes=0-1\r\n",
        pytest.param("bytes=" + "9" * 1100 + "-", id="oversized-range"),
    ],
)
async def test_invalid_and_multipart_ranges_lease_before_failing(
    admitted, files, method, range_header
):
    files.receipt = replace(files.receipt, sha256=admitted.sha256)
    with pytest.raises(ApplicationError) as planned:
        plan_managed_object_response(admitted, method=method, range_header=range_header)
    with pytest.raises(ApplicationError) as actual:
        await managed_object_response(
            admitted, files, method=method, range_header=range_header
        )
    for error in (planned.value, actual.value):
        assert error.status_code == 416
        assert error.code == "content.range.not.satisfiable"
        assert error.safe_params == {"size_bytes": 20}
        assert error.headers == {
            **PRIVATE_HEADERS,
            "Accept-Ranges": "bytes",
            "Content-Range": "bytes */20",
        }
    assert files.lease_calls == [admitted.object_id]
    assert not files.storage.opens and not files.active_leases


@pytest.mark.parametrize("method", ["GET", "HEAD"])
@pytest.mark.parametrize("conditional", [False, True])
async def test_empty_object_plan_parity(admitted, files, method, conditional):
    admitted = replace(admitted, size_bytes=0)
    conditions = {"if_none_match": "*" if conditional else None}
    plan = plan_managed_object_response(admitted, method=method, **conditions)
    assert plan.status_code == (304 if conditional else 200)
    assert plan.start is plan.end is None
    assert plan.length == 0
    assert plan.has_body is (method == "GET" and not conditional)
    assert plan.headers.get("Content-Length") == (None if conditional else "0")
    await assert_response_matches_plan(
        admitted, files, plan, method=method, **conditions
    )
    for range_header in ("bytes=0-", "bytes=-1", "bytes=0-0"):
        with pytest.raises(ApplicationError) as error:
            plan_managed_object_response(
                admitted, method=method, range_header=range_header
            )
        assert error.value.status_code == 416
        assert error.value.headers["Content-Range"] == "bytes */0"


@pytest.mark.parametrize("method", ["GET", "HEAD"])
@pytest.mark.parametrize("range_header", [None, "bytes=1-2"])
@pytest.mark.parametrize(
    "media_type,content_type",
    [
        ("text/plain", "text/plain; charset=utf-8"),
        ("text/vtt; language=en", "text/vtt; language=en; charset=utf-8"),
        ("text/plain; Charset=ISO-8859-1", "text/plain; Charset=ISO-8859-1"),
        ("Text/plain", "Text/plain"),
        ("application/json", "application/json"),
        ("image/svg+xml", "image/svg+xml"),
        ("", ""),
        (None, None),
    ],
)
async def test_media_type_uses_exact_starlette_charset_rules(
    admitted, files, method, range_header, media_type, content_type
):
    admitted = replace(admitted, media_type=media_type)
    plan = plan_managed_object_response(
        admitted, method=method, range_header=range_header
    )
    assert plan.headers.get("Content-Type") == content_type
    assert plan.headers.get("Content-Type") == Response(
        media_type=media_type
    ).headers.get("content-type")
    await assert_response_matches_plan(
        admitted, files, plan, method=method, range_header=range_header
    )


@pytest.mark.parametrize("size", [0, MAX_OBJECT_BYTES])
def test_metadata_size_limits_are_inclusive(admitted, size):
    plan = plan_managed_object_response(
        replace(admitted, size_bytes=size), method="GET"
    )
    assert plan.length == size and plan.has_body


@pytest.mark.parametrize(
    "change",
    [
        {"size_bytes": -1},
        {"size_bytes": True},
        {"size_bytes": 20.0},
        {"size_bytes": "20"},
        {"size_bytes": MAX_OBJECT_BYTES + 1},
        {"sha256": None},
        {"sha256": "a" * 63},
        {"sha256": "A" * 64},
        {"sha256": "z" * 64},
    ],
)
async def test_invalid_metadata_precedes_conditionals_and_leasing(
    admitted, files, change
):
    admitted = replace(admitted, **change)
    with pytest.raises(ApplicationError) as planned:
        plan_managed_object_response(admitted, method="HEAD", if_none_match="*")
    with pytest.raises(ApplicationError) as actual:
        await managed_object_response(admitted, files, method="HEAD", if_none_match="*")
    for error in (planned.value, actual.value):
        assert error.status_code == 502
        assert error.code == "content.resource.integrity.failed"
        assert error.headers == PRIVATE_HEADERS
    assert not files.lease_calls and not files.storage.opens


@pytest.mark.parametrize("method", ["POST", "OPTIONS", "DELETE", "get", "head", ""])
async def test_invalid_method_precedes_metadata_and_leasing(admitted, files, method):
    admitted = replace(admitted, size_bytes=-1)
    with pytest.raises(ApplicationError) as planned:
        plan_managed_object_response(admitted, method=method, if_none_match="*")
    with pytest.raises(ApplicationError) as actual:
        await managed_object_response(admitted, files, method=method, if_none_match="*")
    for error in (planned.value, actual.value):
        assert error.status_code == 405
        assert error.code == "content.method.not.allowed"
        assert error.headers == {**PRIVATE_HEADERS, "Allow": "GET, HEAD"}
    assert not files.lease_calls and not files.storage.opens


@pytest.mark.parametrize("method", ["GET", "HEAD"])
@pytest.mark.parametrize("conditional", [False, True])
@pytest.mark.parametrize("failure", ["size", "hash", "unavailable"])
async def test_live_receipt_failure_precedes_304_and_invalid_range(
    admitted, files, method, conditional, failure
):
    files.receipt = replace(
        files.receipt,
        size_bytes=21 if failure == "size" else admitted.size_bytes,
        sha256="b" * 64 if failure == "hash" else admitted.sha256,
    )
    if failure == "unavailable":
        files.lease_error = StorageError("storage.not_found")
    with pytest.raises(ApplicationError) as error:
        await managed_object_response(
            admitted,
            files,
            method=method,
            if_none_match="*" if conditional else None,
            range_header="invalid",
        )
    assert error.value.status_code == (404 if failure == "unavailable" else 502)
    assert error.value.headers == PRIVATE_HEADERS
    assert files.lease_calls == [admitted.object_id]
    assert not files.storage.opens and not files.active_leases
