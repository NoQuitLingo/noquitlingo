from __future__ import annotations

from noquitlingo_dictionary.contracts import DictionaryQueryService
from noquitlingo_dictionary.runtime.artifact_query import ArtifactDictionaryQueryService

from .source_registry_service import dictionary_source_registry


class SourceDictionaryQueryService(ArtifactDictionaryQueryService):
    def __init__(
        self,
        registry=None,
    ):
        super().__init__(
            registry=registry or dictionary_source_registry,
        )


dictionary_query_service: DictionaryQueryService = SourceDictionaryQueryService()
