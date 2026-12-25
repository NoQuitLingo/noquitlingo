"""Assertions for admitted immutable representations, never error/control replies."""

import re


def assert_retained(response, *, key, revision, etag=None):
    assert response.status_code in {200, 206, 304}
    assert response.headers["cache-control"] == "private, max-age=0"
    assert response.headers["x-noquitlingo-local-retention"] == "v1"
    assert response.headers["x-noquitlingo-content-key"] == key
    assert response.headers["x-noquitlingo-content-revision"] == revision
    assert re.fullmatch(r'(?:W/)?"[^"\r\n]+"', response.headers["etag"])
    if etag is not None:
        assert response.headers["etag"] == etag
    assert {"authorization", "x-noquitlingo-local-profile-id"} <= {
        field.strip().lower() for field in response.headers["vary"].split(",")
    }


def assert_ephemeral(response):
    assert response.headers["cache-control"] in {"no-store", "private, no-store"}
    assert_not_retained(response)


def assert_not_retained(response):
    for field in (
        "x-noquitlingo-local-retention",
        "x-noquitlingo-content-key",
        "x-noquitlingo-content-revision",
    ):
        assert field not in response.headers
