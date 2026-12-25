def test_shared_dictionary_package_imports_without_repo_prefixed_module_path():
    from noquitlingo_dictionary.parsers.collins import collins_parser
    from noquitlingo_dictionary.schemas.collins import CollinsWord

    assert collins_parser is not None
    assert CollinsWord is not None


def test_shared_dictionary_package_imports_contracts_and_runtime():
    from noquitlingo_dictionary.contracts import DictionaryQueryService
    from noquitlingo_dictionary.runtime.artifact_query import (
        ArtifactDictionaryQueryService,
    )

    assert DictionaryQueryService is not None
    assert ArtifactDictionaryQueryService is not None


def test_dictionary_package_public_api_imports():
    from noquitlingo_dictionary import process_dictionary_html
    from noquitlingo_dictionary.contracts import DictionaryQueryService
    from noquitlingo_dictionary.runtime.artifact_query import (
        ArtifactDictionaryQueryService,
    )

    assert process_dictionary_html is not None
    assert DictionaryQueryService is not None
    assert ArtifactDictionaryQueryService is not None
