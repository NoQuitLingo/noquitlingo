from __future__ import annotations

import logging
from urllib.parse import quote

import httpx
import pytest

from app.services.core.observability import (
    SafeConsoleFormatter,
    StructuredJsonFormatter,
)
from app.services.dictionary.remote_query_service import (
    DictionaryServiceClientError,
    RemoteDictionaryQueryService,
)
from app.services.dictionary.source_registry_service import (
    RemoteDictionarySourceService,
)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "operation",
    ["aggregate", "lookup", "lookup_html", "lookup_resource", "invalid_response"],
)
async def test_dictionary_failure_sinks_exclude_selection_and_url(
    operation, caplog, monkeypatch
):
    selection = "synthetic private selection sentinel"

    class Client:
        async def get(self, url, **_kwargs):
            request = httpx.Request("GET", url)
            if operation == "invalid_response":
                return httpx.Response(200, request=request, json={"word": selection})
            return httpx.Response(503, request=request)

    service = (
        RemoteDictionaryQueryService("http://dictionary.invalid")
        if operation == "aggregate"
        else RemoteDictionarySourceService("http://dictionary.invalid")
    )
    monkeypatch.setattr(service, "_client", Client())
    caplog.set_level(logging.ERROR)
    records = []
    if operation == "aggregate":
        results = await service.lookup_sources(selection, ["free_test"])
        assert (
            results[0].found is False
        )  # Preserve the existing Reading aggregate contract.
    else:
        method = "lookup" if operation == "invalid_response" else operation
        with pytest.raises(DictionaryServiceClientError) as failure:
            await getattr(service, method)("free_test", selection)
        error = failure.value
        # Include the outer uncaught-error sink, not only the service's message.
        records.append(
            logging.LogRecord(
                "app.test",
                logging.ERROR,
                __file__,
                1,
                "request failed",
                (),
                (type(error), error, error.__traceback__),
            )
        )
    records.extend(caplog.records)
    assert records
    for formatter in (SafeConsoleFormatter(), StructuredJsonFormatter()):
        rendered = "\n".join(formatter.format(record) for record in records)
        assert selection not in rendered
        assert quote(selection, safe="") not in rendered
        assert "HTTPStatusError" in rendered or operation == "invalid_response"


def test_managed_dictionary_launch_disables_selection_bearing_access_log():
    from app.services.dictionary.managed_service import (
        create_managed_dictionary_service_controller,
    )

    controller = create_managed_dictionary_service_controller()
    assert "--no-access-log" in controller.command.split()
