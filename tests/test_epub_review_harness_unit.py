"""The review tool handles retained JSON only; no application or corpus fixtures."""

import gzip
import http.client
import json
import threading
from pathlib import Path
from urllib.parse import urlsplit

import pytest

from scripts.benchmarks import epub_review as review


def saved(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf8")
    return {"path": str(path)}


def profile(tmp_path):
    a, b = "a" * 64, "b" * 64
    membership = saved(
        tmp_path / "membership.json",
        {
            "books": [
                {"sha256": a, "relative_path": "first.epub"},
                {"sha256": b, "relative_path": "second.epub"},
            ]
        },
    )
    baseline = saved(
        tmp_path / "baseline.json",
        {
            "books": [
                {
                    "sha256": a,
                    "outcomes": [
                        {"fidelity_status": "pass"},
                        {"fidelity_status": "fail"},
                    ],
                },
                {"sha256": b, "assignments": [{"fidelity": "not_run"}]},
            ]
        },
    )
    before = saved(
        tmp_path / "before.json",
        {
            "blocks": [
                {
                    "kind": "paragraph",
                    "text": "A😀. B.",
                    "sentence_spans": [{"start": 0, "end": 3}, {"start": 4, "end": 6}],
                }
            ]
        },
    )
    after = saved(
        tmp_path / "after.json",
        {
            "blocks": [
                {
                    "kind": "paragraph",
                    "text": "A😀. B.",
                    "sentence_spans": [{"start": 0, "end": 6}],
                }
            ]
        },
    )
    refusal = saved(
        tmp_path / "refusal.json",
        {
            "input_sha256": a,
            "candidate_accepted_within_original_limits": False,
            "publication": None,
        },
    )
    value = {
        "schema": "epub-repair-review-profile-v1",
        "expected_sources": 2,
        "expected_source_set_sha256": review.digest((a + "\n" + b + "\n").encode()),
        "expected_historical_counts": {"fail": 1, "not_completed": 1},
        "title": "Synthetic review",
        "candidate": {"status": "not approved"},
        "scope_notes": ["Saved fixture only"],
        "cohorts": [{"id": 1, "membership": membership, "baseline": baseline}],
        "candidate_results": [{"ref": refusal}],
        "fixes": [
            {
                "id": "fixture",
                "title": "A boundary repair",
                "why": "Split was wrong",
                "how": "Preserve the context",
                "review_for": "Stored sentences",
                "kind": "correctness",
                "scope": "Synthetic only",
                "commits": [],
                "cases": [
                    {
                        "id": "pair",
                        "title": "One paragraph",
                        "scope": "Synthetic",
                        "book_sha256": a,
                        "before": before,
                        "after": after,
                    },
                    {
                        "id": "missing",
                        "title": "Unretained baseline",
                        "scope": "Missing evidence",
                        "after": after,
                    },
                ],
                "evidence": [baseline],
            }
        ],
    }
    return value


def build(tmp_path, value):
    path = tmp_path / "profile.json"
    path.write_text(json.dumps(value), encoding="utf8")
    output = tmp_path / "bundle"
    return output, review.build(path, output)


def test_bundle_conserves_sources_and_separates_refusal_missing_and_parsed_pair(
    tmp_path,
):
    output, result = build(tmp_path, profile(tmp_path))
    assert result["books"] == 2
    assert result["historical_counts"] == {"fail": 1, "not_completed": 1}
    assert result["candidate_counts"] == {"failed": 1, "not_run": 1}
    manifest = json.loads((output / "manifest.json").read_bytes())
    assert manifest["full_current_parsed_pairs"] == 0
    for name, pin in manifest["viewer_assets"].items():
        raw = (output / name).read_bytes()
        assert pin == {"bytes": len(raw), "sha256": review.digest(raw)}
    pair = json.loads((output / "cases/pair.json").read_bytes())
    assert pair["paired"] and not pair["equal"]
    assert pair["changed_blocks"] == [0]
    assert pair["before"]["blocks"][0]["sentences"][0]["text"] == "A😀."
    assert (
        json.loads((output / "raw/pair-before.json").read_bytes())["blocks"][0]["text"]
        == "A😀. B."
    )
    missing = json.loads((output / "cases/missing.json").read_bytes())
    assert not missing["paired"] and not missing["before"]["available"]
    assert (output / "review.js").is_file()
    with pytest.raises(ValueError, match="fresh output"):
        review.build(tmp_path / "profile.json", output)
    assert (output / "manifest.json").read_bytes() == review.encoded(manifest)


@pytest.mark.parametrize(
    "fault",
    [
        "duplicate_source",
        "count",
        "digest",
        "historical_counts",
        "unknown_status",
        "outside_cohort",
        "duplicate_case",
        "duplicate_fix",
        "outside_case",
    ],
)
def test_profile_rejects_false_conservation_and_identity(tmp_path, fault):
    value = profile(tmp_path)
    if fault == "duplicate_source":
        value["cohorts"].append(value["cohorts"][0])
    elif fault == "count":
        value["expected_sources"] = 3
    elif fault == "digest":
        value["expected_source_set_sha256"] = "c" * 64
    elif fault == "historical_counts":
        value["expected_historical_counts"] = {"pass": 2}
    elif fault in ("unknown_status", "outside_cohort"):
        path = Path(value["cohorts"][0]["baseline"]["path"])
        report = json.loads(path.read_bytes())
        if fault == "unknown_status":
            report["books"][0]["outcomes"][0]["fidelity_status"] = "probably_ok"
        else:
            report["books"][0]["sha256"] = "c" * 64
        saved(path, report)
    elif fault == "duplicate_case":
        value["fixes"][0]["cases"].append(value["fixes"][0]["cases"][0])
    elif fault == "duplicate_fix":
        value["fixes"].append(value["fixes"][0])
    else:
        value["fixes"][0]["cases"][0]["book_sha256"] = "c" * 64
    with pytest.raises(ValueError):
        build(tmp_path, value)


def test_json_pins_selectors_and_bounded_decompression(tmp_path, monkeypatch):
    path = tmp_path / "saved.json.gz"
    path.write_bytes(gzip.compress(b'{"rows":[{"text":"kept"}]}'))
    inputs = review.Inputs(tmp_path)
    ref = {
        "path": path.name,
        "sha256": review.digest(path.read_bytes()),
        "select": ["rows", 0],
    }
    assert inputs.read(ref) == {"text": "kept"}
    assert inputs.provenance(ref)["sha256"] == ref["sha256"]
    path.write_bytes(gzip.compress(b'{"rows":[]}'))
    with pytest.raises(ValueError, match="digest mismatch"):
        inputs.read(ref)
    with pytest.raises(ValueError, match="changed during"):
        inputs.read({"path": path.name})
    raw = b'"' + b" " * 300 + b'"'
    path.write_bytes(gzip.compress(raw))
    monkeypatch.setattr(review, "MAX_JSON_BYTES", 100)
    with pytest.raises(ValueError, match="decompression"):
        review.Inputs(tmp_path).read({"path": path.name})
    epub = tmp_path / "original.epub"
    epub.write_bytes(b"not a review input")
    with pytest.raises(ValueError, match="JSON files"):
        inputs.read({"path": epub.name})


def test_invalid_coordinates_fail_instead_of_inventing_sentence_text():
    with pytest.raises(ValueError, match="coordinates"):
        review.display_blocks(
            {"blocks": [{"text": "😀.", "sentence_spans": [{"start": 0, "end": 3}]}]}
        )


def test_loopback_server_token_host_head_and_containment(tmp_path):
    output, _ = build(tmp_path, profile(tmp_path))
    outside = tmp_path / "private.json"
    outside.write_text('"outside"', encoding="utf8")
    try:
        (output / "escape.json").symlink_to(outside)
        symlink = True
    except OSError:
        symlink = False  # Windows without symbolic-link privileges.
    server, launch = review.review_server(output)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
    cookie = None

    def request(path, method="GET", **extra):
        headers = {"Cookie": cookie} if cookie else {}
        headers.update(extra)
        conn.request(method, path, headers=headers)
        response = conn.getresponse()
        return response.status, dict(response.getheaders()), response.read()

    try:
        assert request("/manifest.json")[0] == 403
        status, headers, _ = request("/?" + urlsplit(launch).query)
        assert status == 303 and headers["Location"] == "/"
        cookie = headers["Set-Cookie"].split(";", 1)[0]
        assert (
            "HttpOnly" in headers["Set-Cookie"]
            and "SameSite=Strict" in headers["Set-Cookie"]
        )
        status, headers, body = request("/manifest.json", "HEAD")
        assert status == 200 and not body and int(headers["Content-Length"]) > 0
        assert (
            headers["Cache-Control"] == "no-store"
            and "frame-ancestors 'none'" in headers["Content-Security-Policy"]
        )
        landing_status, _, landing = request("/")
        assert landing_status == 200 and b"<!doctype html>" in landing
        assert request("/manifest.json")[0] == 200
        assert request("/manifest.json", Host="rebind.invalid")[0] == 403
        assert request("/books/")[0] == 404
        assert request("/%2e%2e/private.json")[0] == 404
        if symlink:
            assert request("/escape.json")[0] == 404
    finally:
        conn.close()
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
