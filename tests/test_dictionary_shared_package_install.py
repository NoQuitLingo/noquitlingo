def test_shared_dictionary_package_imports_without_repo_prefixed_module_path():
    from lumoralingo_dictionary.parsers.collins import collins_parser
    from lumoralingo_dictionary.schemas.collins import CollinsWord

    assert collins_parser is not None
    assert CollinsWord is not None


def test_shared_dictionary_package_imports_contracts_and_runtime():
    from lumoralingo_dictionary.contracts import DictionaryQueryService
    from lumoralingo_dictionary.runtime.query import LocalDictionaryQueryService

    assert DictionaryQueryService is not None
    assert LocalDictionaryQueryService is not None
